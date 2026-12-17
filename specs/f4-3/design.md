# f4-3 Design: Consume loop with ack

## Context

The API writes a job and publishes `{jobId, text}` to `inference.jobs` (f3-1). Nothing consumes it yet. f4-3 adds the worker process that turns a queued job into a `done` one. It uses `model.py` (f4-1) and `db.py` (f4-2), and acks only after the DB commit (hard rule 3). This step only writes `specs/f4-3/design.md`. No code is written.

Note: pika is not in `~/venvs/ie-model` yet. The latest release on the index is 1.5.2.

## Modules

| Module | Change |
|---|---|
| `worker/worker.py` | **Create.** Constants, `connect_with_retry`, `declare_topology`, `handle_message`, `main`. |
| `worker/requirements.txt` | **Edit.** Add `pika>=1.5,<1.6`. |

Reused as is:
- `worker/model.py`: `load()` and `predict(texts)`.
- `worker/db.py`: `claim(job_id) -> bool` and `complete(job_id, label, score) -> bool`, each committing its own transaction before returning.
- `api/src/queue/publisher.js`: the source of truth for the names, topology and backoff numbers. The worker mirrors it exactly.

## Constants (in `worker/worker.py`)

```python
JOBS_QUEUE = "inference.jobs"
DLX = "jobs.dlx"
DLQ = "inference.jobs.dlq"
MAX_ATTEMPTS = 10
BASE_DELAY_MS = 250
MAX_DELAY_MS = 5000
```

## Functions (in `worker/worker.py`)

- **`log = logging.getLogger("worker")`**. Stdlib logging, configured in `main()` only (`logging.basicConfig(level=INFO)`), so importing the module has no side effects.
- **`connect_with_retry(url, sleep=time.sleep)`**:
  - For `attempt` in 1..10: try `pika.BlockingConnection(pika.URLParameters(url))` and return it.
  - On `pika.exceptions.AMQPConnectionError`:
    - If `attempt == MAX_ATTEMPTS`: log a warning and break.
    - Otherwise compute `delay_ms = min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempt - 1))`, log a warning, then `sleep(delay_ms / 1000)`.
  - After the loop, raise `RuntimeError("RabbitMQ connection failed after 10 attempts")`.
  - Log lines carry only `attempt`, `MAX_ATTEMPTS`, `delay_ms` and `type(err).__name__`. Never the URL, and never `str(err)`, since either may contain credentials (same rule as `publisher.js`).
  - `sleep` is a parameter so tests can check the delays without waiting.
- **`declare_topology(ch)`**, in this order, the same as `publisher.js`:
  1. `ch.exchange_declare(exchange=DLX, exchange_type="fanout", durable=True)`
  2. `ch.queue_declare(queue=DLQ, durable=True)`
  3. `ch.queue_bind(queue=DLQ, exchange=DLX, routing_key="")`
  4. `ch.queue_declare(queue=JOBS_QUEUE, durable=True, arguments={"x-dead-letter-exchange": DLX})`
  - No `x-queue-type` and no other arguments. The broker already holds `inference.jobs` with exactly this argument. Leaving it out, or adding any other argument, makes the declare fail with `PRECONDITION_FAILED` (406) and closes the channel.
- **`handle_message(ch, method, properties, body)`**: the `on_message_callback`.
  1. Parse: `msg = json.loads(body)`, then `job_id = msg["jobId"]` and `text = msg["text"]`, checking both are `str`. `job_id` must also parse as a UUID with `uuid.UUID(job_id)`, because `jobs.id` is a `uuid` column.
     - On any parse error (bad JSON, missing key, wrong type, or a `ValueError` from a non-UUID `jobId`): log `delivery_tag` and the error type, then `ch.basic_nack(delivery_tag=method.delivery_tag, requeue=False)` and return. The message dead-letters to `inference.jobs.dlq`, so a poison message can't loop.
  2. `if not db.claim(job_id)`: no such row. Log a warning with `job_id`, `basic_nack(requeue=False)` and return.
  3. `result = model.predict([text])[0]`.
  4. `db.complete(job_id, result["label"], result["score"])`. This returns only after its transaction has committed.
  5. `ch.basic_ack(delivery_tag=method.delivery_tag)`. This is the only ack, and it comes strictly after step 4.
  6. Log an info line with `job_id` and `label`.
- **`main()`**:
  1. `logging.basicConfig(level=logging.INFO)`.
  2. Read `RABBITMQ_URL`. If it is missing or empty, raise `RuntimeError("RABBITMQ_URL is not set")`. (`DATABASE_URL` and `MODEL_NAME` are checked by `db._connect()` and `model.load()`.)
  3. `model.load()`: the model loads once, before consuming.
  4. `conn = connect_with_retry(url)`, then `ch = conn.channel()`.
  5. `declare_topology(ch)`.
  6. `ch.basic_qos(prefetch_count=1)`.
  7. `ch.basic_consume(queue=JOBS_QUEUE, on_message_callback=handle_message, auto_ack=False)`.
  8. Log "worker ready" (without the URL), then `ch.start_consuming()`.
- **`if __name__ == "__main__": main()`**: the only startup path, so `import worker` connects to nothing and loads no model.

Rules:
- Never `auto_ack=True`.
- Never `requeue=True`. The only `basic_nack` calls use `requeue=False`.
- No `basic_reject`, retry counting, `x-attempt` handling, duplicate checks, batching, signal handlers or thread settings (f6-1, f6-2, f8-2, f10-1).

## Order of operations

1. `python worker.py` → `main()`: env check → `model.load()` → connect with retry → channel → topology → `basic_qos(1)` → `basic_consume` → `start_consuming()`.
2. Per delivery (at most one unacked at a time, because prefetch is 1): parse → `claim` (commits) → `predict` → `complete` (commits) → `basic_ack`.
3. Then the broker delivers the next message.

## Error handling

| Case | Result |
|---|---|
| `RABBITMQ_URL` unset | `RuntimeError` before the model loads; the process exits non-zero. |
| `MODEL_NAME` unset or the model fails to load | Raised by `model.load()` before connecting; the process exits. |
| RabbitMQ unreachable | Retries with delays of 250, 500, 1000, 2000, 4000, 5000, 5000, 5000 and 5000 ms, then raises `RuntimeError` after the 10th attempt. The URL is never logged. |
| Topology mismatch (`PRECONDITION_FAILED`) | `pika.exceptions.ChannelClosedByBroker` propagates and the process exits. That's the signal that the declares have drifted from `publisher.js`. |
| Malformed message body (bad JSON, missing key, wrong type, or a `jobId` that is not a UUID) | `basic_nack(requeue=False)`, so the message dead-letters. Nothing is written to the DB, and a non-UUID `jobId` never reaches `claim`, so it can't crash-loop the worker. |
| `claim` returns `False` (unknown `jobId`) | `basic_nack(requeue=False)`. |
| `claim`, `predict` or `complete` raises (DB down, model error) | Not caught. The exception escapes `start_consuming()` and the process exits without acking. The broker returns the unacked message to the queue when the connection closes, so no job is lost. Retries and the DLQ path are f6-2. |
| Connection drops while consuming | `start_consuming()` raises and the process exits. Restarting is the supervisor's job (f5-2 compose `restart`). |

## How each acceptance criterion is met

- **Job shows `done` with a label and score within 3 s:**
  - The API publishes `{jobId, text}`.
  - The worker, with the model already loaded, claims, predicts, completes (commits) and acks.
  - `GET /jobs/:id` (f3-2) reads the committed row: `status: done`, `label`, `score`.
- **`rabbitmqctl list_queues` shows `inference.jobs` with 0 messages and 1 consumer:**
  - The single `basic_consume` registers one consumer.
  - The ack after `complete` removes the message.
  - Prefetch 1 and manual acks mean nothing is left unacked.
- **The worker starts against the existing queue:** `declare_topology` matches `publisher.js` argument for argument, so there is no `PRECONDITION_FAILED`.

## Verification

**Run by /validate only. /tasks and /build must not run these commands, start the worker or the API server, run curl, or write or run tests. Tests are written by /validate's test-writer.**

- /build: `~/venvs/ie-model/bin/pip install -r worker/requirements.txt` (exits by itself), confirm pika 1.5.x is installed, and confirm the `BlockingConnection`, `URLParameters`, `exchange_declare`, `queue_declare`, `queue_bind`, `basic_qos`, `basic_consume`, `basic_ack` and `basic_nack` signatures against the installed pika source. `python -c "import worker"` from `worker/` may be run, because it connects to nothing and exits.
- /validate:
  - With `DATABASE_URL`, `RABBITMQ_URL` and `MODEL_NAME` exported in `~/venvs/ie-model` and the API running, purge `inference.jobs`.
  - Start `(cd worker && python worker.py)` in the background.
  - Run the spec's `post` / `jid` / `curl $API/jobs/$ID` check and `docker compose exec rabbitmq rabbitmqctl list_queues name messages consumers`.
  - Stop the worker.
  - /validate's test-writer owns `worker/tests/`, which holds unit tests for `handle_message` order, the backoff delays and the topology arguments, using fakes, with no broker and no model.
