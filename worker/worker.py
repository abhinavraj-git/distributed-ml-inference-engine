"""Consume loop: claim -> predict -> complete -> ack, one message at a time."""

import json
import logging
import os
import time
import uuid

import pika

import db
import model

log = logging.getLogger("worker")

JOBS_QUEUE = "inference.jobs"
DLX = "jobs.dlx"
DLQ = "inference.jobs.dlq"

MAX_ATTEMPTS = 10
BASE_DELAY_MS = 250
MAX_DELAY_MS = 5000


# Never log the URL or str(err): either may carry the credentials.
def connect_with_retry(url, sleep=time.sleep):
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            return pika.BlockingConnection(pika.URLParameters(url))
        except pika.exceptions.AMQPConnectionError as err:
            if attempt == MAX_ATTEMPTS:
                log.warning(
                    "RabbitMQ connect failed attempt=%d/%d error=%s",
                    attempt,
                    MAX_ATTEMPTS,
                    type(err).__name__,
                )
                break
            delay_ms = min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempt - 1))
            log.warning(
                "RabbitMQ connect failed, retrying attempt=%d/%d delay_ms=%d error=%s",
                attempt,
                MAX_ATTEMPTS,
                delay_ms,
                type(err).__name__,
            )
            sleep(delay_ms / 1000)
    raise RuntimeError(f"RabbitMQ connection failed after {MAX_ATTEMPTS} attempts")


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

    result = model.predict([text])[0]
    if db.complete(job_id, result["label"], result["score"]):
        log.info("result_written job_id=%s", job_id)
    else:
        log.info("duplicate_skipped job_id=%s", job_id)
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
    log.info("worker ready queue=%s", JOBS_QUEUE)
    ch.start_consuming()


if __name__ == "__main__":
    main()
