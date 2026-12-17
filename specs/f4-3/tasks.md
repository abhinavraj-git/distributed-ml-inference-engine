# f4-3 Tasks: Consume loop with ack

/tasks and /build must not start the worker or the API server, run curl, run the acceptance checks, or write or run tests. /validate does that, and its test-writer writes the tests.

- [x] 1. Append `pika>=1.5,<1.6` to `worker/requirements.txt`, keeping the existing lines unchanged. Files: `worker/requirements.txt`
- [x] 2. Install and confirm:
  - Run `~/venvs/ie-model/bin/pip install -r worker/requirements.txt` (exits by itself).
  - Run `~/venvs/ie-model/bin/python -c "import pika; print(pika.__version__)"` and confirm 1.5.x.
  Files: none
- [x] 3. Confirm against the installed pika 1.5 source, without guessing:
  - `pika.BlockingConnection(pika.URLParameters(url))` and `pika.exceptions.AMQPConnectionError`.
  - `exchange_declare(exchange, exchange_type, durable)`, `queue_declare(queue, durable, arguments)` and `queue_bind(queue, exchange, routing_key)`.
  - `basic_qos(prefetch_count)` and `basic_consume(queue, on_message_callback, auto_ack)`.
  - The callback signature `(ch, method, properties, body)`.
  - `basic_ack(delivery_tag)` and `basic_nack(delivery_tag, requeue)`.
  Files: none (read-only)
- [x] 4. Create `worker/worker.py` with:
  - Imports `json`, `logging`, `os`, `time`, `pika`, `db`, `model`.
  - `log = logging.getLogger("worker")`.
  - The constants `JOBS_QUEUE`, `DLX`, `DLQ`, `MAX_ATTEMPTS = 10`, `BASE_DELAY_MS = 250` and `MAX_DELAY_MS = 5000`.
  - No logging config and no connection or model load at import time.
  Files: `worker/worker.py`
- [x] 5. Add `connect_with_retry(url, sleep=time.sleep)` to `worker/worker.py`:
  - Try attempts 1..10 of `pika.BlockingConnection(pika.URLParameters(url))`.
  - On `AMQPConnectionError`, sleep `min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempt - 1)) / 1000` seconds, but not after the 10th attempt.
  - Then raise `RuntimeError("RabbitMQ connection failed after 10 attempts")`.
  - Log only the attempt, max attempts, delay and error type name. Never the URL or `str(err)`.
  Files: `worker/worker.py`
- [x] 6. Add `declare_topology(ch)` to `worker/worker.py`, mirroring `api/src/queue/publisher.js` in order:
  1. Exchange `jobs.dlx` (fanout, durable).
  2. Queue `inference.jobs.dlq` (durable).
  3. Bind the DLQ to `jobs.dlx` with `routing_key=""`.
  4. Queue `inference.jobs` (durable) with `arguments={"x-dead-letter-exchange": DLX}` only, and no `x-queue-type`.
  Files: `worker/worker.py`
- [x] 7. Add `handle_message(ch, method, properties, body)` to `worker/worker.py`:
  - Parse `{jobId, text}` as str. On any parse error, `basic_nack(delivery_tag, requeue=False)` and return.
  - If `db.claim(job_id)` is `False`, log a warning, `basic_nack(requeue=False)` and return.
  - `model.predict([text])[0]`, then `db.complete(job_id, label, score)`.
  - Then `basic_ack(delivery_tag)`, and only after `complete` returns.
  - Log `job_id` and `label`. No `try`/`except` around claim, predict or complete.
  Files: `worker/worker.py`
- [x] 8. Add `main()` and `if __name__ == "__main__": main()` to `worker/worker.py`:
  - `logging.basicConfig(level=logging.INFO)`.
  - Raise `RuntimeError` if `RABBITMQ_URL` is missing or empty.
  - Then `model.load()`, `connect_with_retry(url)`, `conn.channel()` and `declare_topology(ch)`.
  - Then `basic_qos(prefetch_count=1)` and `basic_consume(queue=JOBS_QUEUE, on_message_callback=handle_message, auto_ack=False)`.
  - Log "worker ready" without the URL, then `start_consuming()`.
  Files: `worker/worker.py`
- [x] 9. Run `(cd worker && ~/venvs/ie-model/bin/python -c "import worker")`. It must exit at once without connecting or loading the model. Files: none
- [x] 10. Check `worker/worker.py` against the design rules:
  - No `auto_ack=True` and no `requeue=True`.
  - The ack comes only after `complete`.
  - Topology arguments are exactly as in `publisher.js`.
  - The URL is never logged.
  - No retry counting, `x-attempt`, duplicate guards, batching, signal handlers or thread settings.
  Files: `worker/worker.py`
