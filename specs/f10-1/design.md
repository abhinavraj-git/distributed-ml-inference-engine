# f10-1 Design: one PyTorch thread per worker, then batch messages

## Constraints

- Threads are set before the first model call.
- Messages are acked only after the batch commit.

## Modules

- **`worker/worker.py`** has three jobs:
  - At startup: read the settings, set the torch threads, then load the model.
  - Collect each batch with `channel.consume`.
  - Process each batch.
- **`worker/model.py`**: `predict` passes `batch_size=len(texts)`.
  - The installed transformers is 5.24.1. Its `Pipeline.__call__` falls back to `batch_size = 1` when none is given, so without this a list of 16 texts runs 16 separate forward passes.
  - Threads stay in `worker.py`, which sets them before `model.load()`. That already comes before the first model call, so nothing else changes in `model.py`.
- **`worker/db.py`** gets a new `complete_batch(rows)` that writes every result in one transaction.
- **`PROGRESS.md`** gets the machine details as a sub-bullet under f10-1.

## Functions

### `worker.py`

- **`read_config()`** returns `(torch_threads, max_batch_size, max_batch_wait_ms)`.
  - Reads `TORCH_THREADS` (default 1), `MAX_BATCH_SIZE` (default 16) and `MAX_BATCH_WAIT_MS` (default 50).
  - Raises `RuntimeError` if a value is not an integer, or if threads or batch size is below 1 or the wait is below 0.
- **`set_torch_threads(n)`** calls `torch.set_num_threads(n)` and logs `torch threads: <torch.get_num_threads()>`.
- **`next_message(ch, timeout_s)`** returns `next(ch.consume(JOBS_QUEUE, auto_ack=False, inactivity_timeout=timeout_s))`, which is either `(method, properties, body)` or `(None, None, None)`.
  - The installed pika is 1.5.2. Its `consume` matches an existing consumer only on `(queue, auto_ack, exclusive)`, so each call with a new timeout picks up the same consumer.
- **`collect_batch(ch, max_size, max_wait_ms, clock=time.monotonic)`** builds one batch:
  - With no batch open, it waits up to the idle timeout (`IDLE_TIMEOUT_S = 1.0`) so it can check `_stopping`.
  - On the first message it sets `deadline = clock() + max_wait_ms / 1000`.
  - It keeps calling `next_message` with `max(0, deadline - clock())` until the batch holds `max_size` messages or the deadline passes, whichever comes first.
  - It returns the list of deliveries, which may be empty.
- **`parse(method, body)`** holds the validation code moved out of `handle_message`. It returns `(job_id, text)`, or nacks with `requeue=False` and returns `None` for a malformed message.
- **`process_batch(ch, deliveries)`** logs `batch size=<n>`, then:
  - If `n == 1`, it calls `handle_message` unchanged. That is how `MAX_BATCH_SIZE=1` behaves exactly like the old loop.
  - Otherwise it handles each delivery in turn:
    - Parse it. A malformed message is nacked and dropped.
    - Claim it with `db.claim(job_id)`. If the job is already done, ack it, log `duplicate_skipped` and drop it.
    - Run `maybe_fail(text)`. If it raises, that one message goes through `handle_failure` and is dropped from the batch.
  - Then, for the remaining claimed messages:
    - `results = model.predict(texts)`, one call for the whole batch. If the number of results doesn't match, raise `ValueError`.
    - `written = db.complete_batch([(job_id, label, score), ...])`, one transaction.
  - If either step raises, `handle_failure` runs for each claimed message, then the function returns.
  - After the commit, each message is acked, logging `result_written` if its job is in `written` and `duplicate_skipped` otherwise. The acks sit outside the try.
- **`_on_signal`** now only sets `_stopping` and logs. It no longer calls `add_callback_threadsafe(stop_consuming)`, because `start_consuming` is gone.
- **`main()`** runs the startup and the loop in the order below.
- **`handle_message`, `handle_failure`, `republish`, `decide` and `get_attempt`** are unchanged.

### `db.py`

- **`complete_batch(rows) -> set[str]`** uses one connection.
  - It runs the same guarded `UPDATE … WHERE id = %s AND status <> 'done' RETURNING id` for each row, then commits once.
  - It returns the ids that changed. With no rows, it returns an empty set without connecting.

### `model.py`

- **`predict`** calls `pipe(texts, truncation=True, batch_size=len(texts))`.

## Order of operations

1. Set up logging and check `RABBITMQ_URL`.
2. Call `read_config()`.
3. Call `set_torch_threads(n)`. This is before `model.load()`, the first model call.
4. Call `model.load()`.
5. Connect, declare the topology, and call `basic_qos(prefetch_count=max_batch_size)`.
6. Install the signal handlers and log `worker ready`.
7. Run the loop until `_stopping` is set: `batch = collect_batch(...)`, and if it is non-empty, `process_batch(ch, batch)`.
8. Close the connection. The broker returns any unacked prefetched messages to the queue, as it did before.
9. Log `shutdown complete`.

Within each batch, the order is:

1. Claim each message, one commit per message.
2. Run one `predict`.
3. Write all results in one transaction and commit.
4. Ack each message.

## Error handling

- **Malformed message:** a per-message nack with `requeue=False`. It never blocks the batch.
- **Claim returns False:** ack and skip.
- **Injected `__FAIL__`:** only that message goes through retry/DLQ, so other jobs don't use up their attempts.
- **Predict, result-count check or `complete_batch` raises:** nothing has been committed, so each claimed message goes through `handle_failure`. Attempts 1 to 2 republish then ack; the last attempt runs `mark_failed` then nacks with `requeue=False` into the DLQ.
- **`handle_failure` itself raises (for example, the DB is down):** the exception propagates, the process exits, the connection closes, and the unacked messages are redelivered. This matches the old behaviour.
- **Shutdown:** a signal mid-batch lets the batch finish, commit and ack. The loop then exits within at most 1 s of idle wait.
- **Our code never sets `requeue=True` and never acks before the commit.**
- **Existing tests:** the f8-2 tests that expect `add_callback_threadsafe(stop_consuming)` and `start_consuming`, and the `prefetch_count=1` assertion, no longer match. `/validate` updates them.

## How each acceptance criterion is met

1. **`up --build --scale worker=3`:** the new env vars are already in `.env`; the only compose change is the api's `RATE_LIMIT_PER_MIN` passthrough (item 7).
2. **`torch threads: 1` appears three times:** step 3 logs it once per worker, with `TORCH_THREADS=1`.
3. **NCPU and `hw.ncpu` recorded:** `/build` fills `PROGRESS.md` using only `sysctl -n hw.ncpu`, `sysctl -n hw.memsize`, `sysctl -n machdep.cpu.brand_string` and `docker info --format '{{.NCPU}} {{.MemTotal}}'`.
4. **Smoke prints `20/20 done`:** the batched path completes every job.
5. **Batch sizes above 1 under chaos load:** `prefetch_count=16` plus the 50 ms window collects several messages per batch, and each batch logs `batch size=<n>`. This check runs after item 6.
6. **Chaos `exit=0`:** each message is acked only after the commit, a killed worker's unacked batch is redelivered, and the guarded SQL makes redelivery harmless.
7. **Chaos run with a higher rate limit:** `docker-compose.yml` gives the api `environment: RATE_LIMIT_PER_MIN: ${RATE_LIMIT_PER_MIN:?RATE_LIMIT_PER_MIN must be set in .env}`. `environment:` overrides `env_file:`, and `${…}` resolves from the shell first, then `.env`. So `RATE_LIMIT_PER_MIN=<high> docker compose up -d --no-deps api` raises it without editing `.env`; without the passthrough the shell value never reaches the container.

## Verification

Run by /validate only. /tasks and /build must not start the server, stop or start containers, run curl, or write or run tests.

```sh
docker compose up -d --build --scale worker=3
docker compose logs worker | grep -i 'torch threads'      # torch threads: 1 ×3
docker info --format '{{.NCPU}}'; sysctl -n hw.ncpu       # recorded in PROGRESS.md
./scripts/smoke.sh                                        # 20/20 done
RATE_LIMIT_PER_MIN=100000 docker compose up -d --no-deps api
node scripts/chaos.js; echo exit=$?                       # exit=0
docker compose logs worker | grep -i 'batch size' | tail -5   # sizes > 1
```
