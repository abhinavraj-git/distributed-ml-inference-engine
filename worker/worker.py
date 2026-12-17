"""Consume loop: claim -> predict -> complete -> ack, one message at a time."""

import json
import logging
import os
import signal
import time
import uuid

import pika

import db
import model

log = logging.getLogger("worker")

JOBS_QUEUE = "inference.jobs"
DLX = "jobs.dlx"
DLQ = "inference.jobs.dlq"

CONNECT_MAX_ATTEMPTS = 10
BASE_DELAY_MS = 250
MAX_DELAY_MS = 5000

# Job delivery attempts before dead-lettering.
MAX_ATTEMPTS = int(os.environ.get("MAX_ATTEMPTS", "3"))

# Shutdown state, set in main() once consuming is set up.
_conn = None
_ch = None
_stopping = False


def _on_signal(signum, frame):
    global _stopping
    if _stopping:
        return
    _stopping = True
    log.info("shutdown started signal=%s", signal.Signals(signum).name)
    # pika runs this from its event dispatch, never mid-callback: the current
    # message finishes, commits and acks before consuming stops.
    try:
        _conn.add_callback_threadsafe(_ch.stop_consuming)
    except Exception as err:
        log.warning("stop_consuming schedule failed error=%s", type(err).__name__)


# Never log the URL or str(err): either may carry the credentials.
def connect_with_retry(url, sleep=time.sleep):
    for attempt in range(1, CONNECT_MAX_ATTEMPTS + 1):
        try:
            return pika.BlockingConnection(pika.URLParameters(url))
        except pika.exceptions.AMQPConnectionError as err:
            if attempt == CONNECT_MAX_ATTEMPTS:
                log.warning(
                    "RabbitMQ connect failed attempt=%d/%d error=%s",
                    attempt,
                    CONNECT_MAX_ATTEMPTS,
                    type(err).__name__,
                )
                break
            delay_ms = min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempt - 1))
            log.warning(
                "RabbitMQ connect failed, retrying attempt=%d/%d delay_ms=%d error=%s",
                attempt,
                CONNECT_MAX_ATTEMPTS,
                delay_ms,
                type(err).__name__,
            )
            sleep(delay_ms / 1000)
    raise RuntimeError(f"RabbitMQ connection failed after {CONNECT_MAX_ATTEMPTS} attempts")


# Must match api/src/queue/publisher.js exactly, or the broker answers PRECONDITION_FAILED.
def declare_topology(ch):
    ch.exchange_declare(exchange=DLX, exchange_type="fanout", durable=True)
    ch.queue_declare(queue=DLQ, durable=True)
    ch.queue_bind(queue=DLQ, exchange=DLX, routing_key="")
    ch.queue_declare(
        queue=JOBS_QUEUE,
        durable=True,
        arguments={"x-dead-letter-exchange": DLX},
    )


def maybe_fail(text):
    if os.environ.get("TEST_HOOKS") == "1" and text == "__FAIL__":
        raise RuntimeError("injected failure")


def get_attempt(properties):
    try:
        return int(properties.headers["x-attempt"])
    except (AttributeError, KeyError, TypeError, ValueError):
        return 1


def decide(attempt, max_attempts):
    return "retry" if attempt < max_attempts else "dead_letter"


def republish(ch, body, attempt):
    ch.basic_publish(
        exchange="",
        routing_key=JOBS_QUEUE,
        body=body,
        properties=pika.BasicProperties(
            delivery_mode=2,
            content_type="application/json",
            headers={"x-attempt": attempt + 1},
        ),
    )


def handle_failure(ch, method, properties, body, job_id, err):
    tag = method.delivery_tag
    attempt = get_attempt(properties)
    if decide(attempt, MAX_ATTEMPTS) == "retry":
        # Republish before ack: a crash in between duplicates the job, never loses it.
        republish(ch, body, attempt)
        ch.basic_ack(delivery_tag=tag)
        log.warning(
            "job_retry job_id=%s attempt=%d/%d error=%s",
            job_id,
            attempt,
            MAX_ATTEMPTS,
            type(err).__name__,
        )
    else:
        # Commit the failure before nacking; the queue's DLX routes the message to the DLQ.
        db.mark_failed(job_id, f"{type(err).__name__}: {err}")
        ch.basic_nack(delivery_tag=tag, requeue=False)
        log.warning(
            "job_dead_lettered job_id=%s attempt=%d/%d error=%s",
            job_id,
            attempt,
            MAX_ATTEMPTS,
            type(err).__name__,
        )


def handle_message(ch, method, properties, body):
    tag = method.delivery_tag
    try:
        msg = json.loads(body)
        job_id = msg["jobId"]
        text = msg["text"]
        if not isinstance(job_id, str) or not isinstance(text, str):
            raise TypeError("jobId and text must be str")
        # jobs.id is a uuid column: reject non-UUIDs here, or claim() raises and the
        # unacked message is redelivered forever.
        uuid.UUID(job_id)
    except (ValueError, KeyError, TypeError) as err:
        log.warning("malformed message delivery_tag=%s error=%s", tag, type(err).__name__)
        ch.basic_nack(delivery_tag=tag, requeue=False)
        return

    if not db.claim(job_id):
        log.info("duplicate_skipped job_id=%s", job_id)
        ch.basic_ack(delivery_tag=tag)
        return

    try:
        maybe_fail(text)
        result = model.predict([text])[0]
        if db.complete(job_id, result["label"], result["score"]):
            log.info("result_written job_id=%s", job_id)
        else:
            log.info("duplicate_skipped job_id=%s", job_id)
    except Exception as err:
        handle_failure(ch, method, properties, body, job_id, err)
        return
    # Outside the try: a failing ack must never trigger a republish.
    # Ack last: once acked, the broker forgets the message, so acking before the commit
    # could lose the job on a crash. Acking after it at worst redelivers, and the
    # guarded SQL in db.py makes a redelivery harmless.
    ch.basic_ack(delivery_tag=tag)


def main():
    logging.basicConfig(level=logging.INFO)
    url = os.environ.get("RABBITMQ_URL")
    if not url:
        raise RuntimeError("RABBITMQ_URL is not set")

    model.load()

    conn = connect_with_retry(url)
    ch = conn.channel()
    declare_topology(ch)
    ch.basic_qos(prefetch_count=1)
    ch.basic_consume(queue=JOBS_QUEUE, on_message_callback=handle_message, auto_ack=False)
    global _conn, _ch
    _conn, _ch = conn, ch
    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)
    log.info("worker ready queue=%s", JOBS_QUEUE)
    ch.start_consuming()
    # Closing the connection returns any unacked delivery to the queue on the broker side.
    try:
        conn.close()
    except Exception as err:
        log.warning("connection close failed error=%s", type(err).__name__)
    if _stopping:
        log.info("shutdown complete")
    else:
        log.warning("consumer stopped without a signal")


if __name__ == "__main__":
    main()
