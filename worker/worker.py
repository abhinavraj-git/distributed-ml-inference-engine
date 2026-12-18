"""Consume loop: collect a batch -> claim each -> one predict -> one commit -> ack each."""

import json
import logging
import os
import signal
import time
import uuid

import pika
import torch

import db
import model

log = logging.getLogger("worker")

JOBS_QUEUE = "inference.jobs"
DLX = "jobs.dlx"
DLQ = "inference.jobs.dlq"

CONNECT_MAX_ATTEMPTS = 10
BASE_DELAY_MS = 250
MAX_DELAY_MS = 5000

# Longest wait for the first message of a batch, so the loop can notice a shutdown signal.
IDLE_TIMEOUT_S = 1.0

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
    # The consume loop checks this flag between batches, so a batch already being
    # processed still commits and acks. A signal during collect_batch can leave up to
    # MAX_BATCH_SIZE - 1 prefetched messages unacked; the broker redelivers them when
    # the connection closes.
    log.info("shutdown started signal=%s", signal.Signals(signum).name)


def _int_env(name, default):
    raw = os.environ.get(name, str(default))
    try:
        return int(raw)
    except ValueError:
        raise RuntimeError(f"{name} must be an integer") from None


def read_config():
    torch_threads = _int_env("TORCH_THREADS", 1)
    max_batch_size = _int_env("MAX_BATCH_SIZE", 16)
    max_batch_wait_ms = _int_env("MAX_BATCH_WAIT_MS", 50)
    if torch_threads < 1:
        raise RuntimeError("TORCH_THREADS must be at least 1")
    if max_batch_size < 1:
        raise RuntimeError("MAX_BATCH_SIZE must be at least 1")
    if max_batch_wait_ms < 0:
        raise RuntimeError("MAX_BATCH_WAIT_MS must be at least 0")
    return torch_threads, max_batch_size, max_batch_wait_ms


# PyTorch: set_num_threads must be called before running eager, JIT or autograd code.
def set_torch_threads(n):
    torch.set_num_threads(n)
    log.info("torch threads: %d", torch.get_num_threads())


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


# pika matches an existing consume() generator on (queue, auto_ack, exclusive) only, so
# each call with a new inactivity_timeout resumes the same consumer.
def next_message(ch, timeout_s):
    return next(ch.consume(JOBS_QUEUE, auto_ack=False, inactivity_timeout=timeout_s))


def collect_batch(ch, max_size, max_wait_ms, clock=time.monotonic):
    global _stopping
    batch = []
    try:
        method, properties, body = next_message(ch, IDLE_TIMEOUT_S)
        if method is None:
            return batch
        batch.append((method, properties, body))
        # The deadline starts when the first message of the batch arrives.
        deadline = clock() + max_wait_ms / 1000
        while len(batch) < max_size:
            remaining = deadline - clock()
            if remaining <= 0:
                break
            method, properties, body = next_message(ch, max(0, remaining))
            if method is None:
                break
            batch.append((method, properties, body))
    except StopIteration:
        # consume() ends when the broker cancels the consumer: stop the main loop normally.
        log.warning("consumer stopped without a signal")
        _stopping = True
    return batch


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


def parse(ch, method, body):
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
        return None
    return job_id, text


def handle_message(ch, method, properties, body):
    tag = method.delivery_tag
    parsed = parse(ch, method, body)
    if parsed is None:
        return
    job_id, text = parsed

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


def process_batch(ch, deliveries):
    log.info("batch size=%d", len(deliveries))
    if len(deliveries) == 1:
        # MAX_BATCH_SIZE=1 behaves exactly like the old one-message loop.
        handle_message(ch, *deliveries[0])
        return

    claimed = []  # (method, properties, body, job_id, text)
    for method, properties, body in deliveries:
        parsed = parse(ch, method, body)
        if parsed is None:
            continue
        job_id, text = parsed
        if not db.claim(job_id):
            log.info("duplicate_skipped job_id=%s", job_id)
            ch.basic_ack(delivery_tag=method.delivery_tag)
            continue
        try:
            maybe_fail(text)
        except Exception as err:
            # Only this message retries; the rest of the batch goes on.
            handle_failure(ch, method, properties, body, job_id, err)
            continue
        claimed.append((method, properties, body, job_id, text))

    if not claimed:
        return

    try:
        results = model.predict([c[4] for c in claimed])
        if len(results) != len(claimed):
            raise ValueError(f"predict returned {len(results)} results for {len(claimed)} texts")
        written = db.complete_batch(
            [(c[3], r["label"], r["score"]) for c, r in zip(claimed, results)]
        )
    except Exception as err:
        # Nothing was committed: every claimed message goes through retry/DLQ.
        for method, properties, body, job_id, _ in claimed:
            handle_failure(ch, method, properties, body, job_id, err)
        return
    # Outside the try, and only after the batch commit: see handle_message.
    for method, _, _, job_id, _ in claimed:
        if job_id in written:
            log.info("result_written job_id=%s", job_id)
        else:
            log.info("duplicate_skipped job_id=%s", job_id)
        ch.basic_ack(delivery_tag=method.delivery_tag)


def main():
    logging.basicConfig(level=logging.INFO)
    url = os.environ.get("RABBITMQ_URL")
    if not url:
        raise RuntimeError("RABBITMQ_URL is not set")

    torch_threads, max_batch_size, max_batch_wait_ms = read_config()
    # Before model.load(), the first model call.
    set_torch_threads(torch_threads)
    model.load()

    conn = connect_with_retry(url)
    ch = conn.channel()
    declare_topology(ch)
    ch.basic_qos(prefetch_count=max_batch_size)
    global _conn, _ch
    _conn, _ch = conn, ch
    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)
    log.info("worker ready queue=%s", JOBS_QUEUE)
    while not _stopping:
        batch = collect_batch(ch, max_batch_size, max_batch_wait_ms)
        if batch:
            process_batch(ch, batch)
    # Closing the connection returns any unacked delivery to the queue on the broker side.
    try:
        conn.close()
    except Exception as err:
        log.warning("connection close failed error=%s", type(err).__name__)
    log.info("shutdown complete")


if __name__ == "__main__":
    main()
