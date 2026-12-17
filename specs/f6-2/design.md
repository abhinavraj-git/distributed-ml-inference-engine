# f6-2 Design: failure test hook, retries and dead-letter queue

## Constraints

- `decide` has no side effects.
- The dead-letter exchange routes rejected messages. The worker never publishes to the DLQ directly.
- Any exception raised while processing a message after claim goes through `decide`.
- Only `/validate` runs the acceptance checks, starts services, and writes or runs pytest. `/tasks` and `/build` must not.

## Modules

- `worker/worker.py` (edit): hook, retry/dead-letter decision, republish, failure path.
- `worker/db.py` (edit): `mark_failed`.
- `.env.example` (edit): add `TEST_HOOKS=0`. `MAX_ATTEMPTS=3` is already present.

## Functions

### worker.py

- Rename the existing connect-retry constant `MAX_ATTEMPTS = 10` to `CONNECT_MAX_ATTEMPTS`, used only by `connect_with_retry`.
- `MAX_ATTEMPTS = int(os.environ.get("MAX_ATTEMPTS", "3"))` at module level. It reads the environment only: no I/O, no logging.
- `maybe_fail(text)`
  - Reads `os.environ.get("TEST_HOOKS")` each time it is called.
  - Raises `RuntimeError("injected failure")` only if that value is `"1"` and `text == "__FAIL__"`.
  - Otherwise it returns `None`.
- `get_attempt(properties) -> int`
  - Returns `int(properties.headers["x-attempt"])` when the header is present and valid.
  - Otherwise returns `1`: no properties, no headers, missing key, or a value that won't convert.
- `decide(attempt, max_attempts) -> "retry" | "dead_letter"`
  - Pure: returns `"retry"` if `attempt < max_attempts`, else `"dead_letter"`.
- `republish(ch, body, attempt)`
  - `ch.basic_publish(exchange="", routing_key=JOBS_QUEUE, body=body, properties=pika.BasicProperties(delivery_mode=2, content_type="application/json", headers={"x-attempt": attempt + 1}))`
  - `body` is the original bytes, unchanged.
- `handle_failure(ch, method, properties, body, job_id, err)`
  1. `attempt = get_attempt(properties)`
  2. `"retry"`: call `republish(ch, body, attempt)`, then `ch.basic_ack(delivery_tag=tag)`.
  3. `"dead_letter"`: call `db.mark_failed(job_id, f"{type(err).__name__}: {err}")`, then `ch.basic_nack(delivery_tag=tag, requeue=False)`.
  4. Each branch logs one line with `job_id`, `attempt` and the outcome.
- `handle_message`
  - `try` contains only `maybe_fail(text)`, `model.predict`, and `db.complete` with its log line.
  - `except Exception as err`: call `handle_failure(...)`, then `return`.
  - `ch.basic_ack(delivery_tag=tag)` sits after the `try`/`except`, outside it. It runs only when the `try` finishes without an exception.
  - The malformed-message path and the claim path are unchanged.

### db.py

- `mark_failed(job_id, error) -> bool`
  - `UPDATE jobs SET status = 'failed', error = %s WHERE id = %s AND status <> 'done' RETURNING id`
  - Sets only `status` and `error`. Does not touch `completed_at`.
  - Commits, then returns whether a row changed. The guard means a `done` row is never modified.

## Order of operations (per message)

1. Parse and validate the message. If malformed, `basic_nack(requeue=False)`. Unchanged.
2. `db.claim(job_id)`. If it returns false, ack as a duplicate. Each claim increments `jobs.attempts`.
3. `try`: `maybe_fail(text)`, then `predict`, then `complete`.
4. If an exception was raised, call `handle_failure` and return.
   - Retry: republish with `x-attempt` + 1 first, then ack the original. A crash in between gives a duplicate, which the idempotent claim absorbs. The job is never lost.
   - Dead-letter: `mark_failed` commits first, then `basic_nack(requeue=False)`. The queue's `x-dead-letter-exchange` (`jobs.dlx`) routes the message to `inference.jobs.dlq`.
5. Otherwise, `ch.basic_ack(tag)` runs outside the `try`. If the ack raises, the exception propagates out of `handle_message` and never reaches `handle_failure`, so a failing ack cannot trigger a republish.

## Error handling

- `requeue=True` is never used. Every nack passes `requeue=False`.
- If `republish` or `mark_failed` raises, the exception propagates and the original message stays unacked. The broker redelivers it when the channel closes. Nothing is lost and nothing is acked early.
- If the final ack raises, the exception propagates. The row is already `done`, so the redelivery is a harmless duplicate.
- `get_attempt` never raises. A bad or missing header gives `1`.
- The error stored in the DB holds only the exception's type and message, never connection URLs.
- Exceptions from `claim` happen before the `try`, so their behaviour is unchanged.

## How each acceptance criterion is met

1. **`TEST_HOOKS=1 ... maybe_fail('__FAIL__')` raises `RuntimeError`:** `maybe_fail` checks the environment when it is called.
2. **Without `TEST_HOOKS`, it prints nothing and connects to nothing:** importing the module only defines constants and functions and reads `MAX_ATTEMPTS`. `main()` stays behind `__main__`. With the hook off, `maybe_fail` returns `None`.
3. **`__FAIL__` ends `failed`, `3` and the error, with 1 message in `inference.jobs.dlq`:**
   - The API publishes with `x-attempt: 1`.
   - Delivery 1: claim sets `attempts=1`. The hook raises, `decide(1, 3)` returns `"retry"`, and the message is republished with `x-attempt: 2`.
   - Delivery 2: `attempts=2`, republished with `x-attempt: 3`.
   - Delivery 3: `attempts=3`, and `decide(3, 3)` returns `"dead_letter"`.
   - `mark_failed` stores `RuntimeError: injected failure`. `basic_nack(requeue=False)` routes the message via `jobs.dlx` to `inference.jobs.dlq`.
   - The attempt count travels in the header, so the result is the same with 3 workers.
4. **`TEST_HOOKS` back to `0`:** a manual step, done by `/validate`.
