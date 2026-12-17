# f4-3 Review: Consume loop with ack

Scope reviewed: the uncommitted working tree on `feature/f4-3` (`worker/worker.py`, `worker/requirements.txt`, `worker/tests/test_worker_unit.py`, `PROGRESS.md`, `specs/f4-3/*`). Compared against `specs/f4-3/spec.md`, `specs/f4-3/design.md`, `api/src/queue/publisher.js`, `CLAUDE.md` and `SCOPE.md`.

Summary: `worker/worker.py` follows `design.md` function for function. Topology (names, types, durability, bind key, the single `x-dead-letter-exchange` argument, declare order) and backoff (10 attempts, `min(5000, 250 * 2**(n-1))`, no sleep after the last attempt, final error message) match `publisher.js`. Hard rules hold: the only `basic_ack` (`worker/worker.py:83`) runs after `db.complete()` returns, and `db.complete()` commits when its `with psycopg.connect()` block exits, which happens before it returns. Both `basic_nack` calls use `requeue=False`, and `auto_ack=False` is set. The URL and `str(err)` are never logged.

## MUST-FIX

1. `worker/worker.py:66-69`: `jobId` is only checked to be a `str`, not a UUID. `jobs.id` is `@db.Uuid` (`api/prisma/schema.prisma`), so a message like `{"jobId":"abc","text":"x"}` makes `db.claim()` raise `psycopg.errors.InvalidTextRepresentation`. Nothing catches it, so the process exits without an ack and the broker returns the message to the head of the queue. With prefetch 1 and the compose `restart` policy (f5-2), the worker then crash-loops on that one message and no other job gets processed. This goes against the design's own rule for malformed bodies ("poison message can't loop", design.md, Functions, `handle_message` step 1, and the "Malformed message body" row of the Error handling table). The API's `GET /jobs/:id` already guards the same uuid cast (`api/src/routes/jobs.js:72`). Fix: in the parse step, validate with `uuid.UUID(job_id)`. It raises `ValueError`, which the existing `except` already catches, so the message is nacked with `requeue=False` and dead-letters. Add a test case with a non-UUID `jobId` string to `test_malformed_body_nacks_without_requeue`.

## NICE-TO-HAVE

1. `worker/worker.py:81`: the `bool` returned by `db.complete()` is ignored. If the row is gone between `claim` and `complete`, the message is acked and logged as "job done" even though nothing was written. Log a warning when it returns `False`. The ack is still correct, because nothing was left uncommitted.
2. `worker/worker.py:76`: after MUST-FIX 1 this is safe. Until then, `job_id` is an untrusted string from the message body and goes straight into the log line, which allows log injection and unbounded length.
3. `worker/worker.py:88`: `logging.basicConfig(level=logging.INFO)` uses the default format, which has no timestamp. Add `format="%(asctime)s %(levelname)s %(name)s %(message)s"` so the worker logs can be read next to the API's pino logs. This is outside the literal design, so record it in the design if adopted.
4. `worker/tests/test_worker_unit.py:15-18`: setting `sys.modules["model"]` to a stub at import time is never undone. Any later test file in the same pytest session that does `import model` (for example, a future model unit test) silently gets the stub. Use a session fixture, or restore the original entry in teardown.
5. `worker/tests/test_worker_unit.py:274-278`: unlike `test_main_requires_rabbitmq_url`, `test_main_empty_rabbitmq_url` does not patch `pika.BlockingConnection` with a guard. A regression that skips the env check would try a real connection, not fail fast.
6. `worker/tests/test_worker_unit.py:90-99`: `test_import_has_no_side_effects` reloads `worker` but does not check that `logging.basicConfig` was not called at import (design.md: "importing the module has no side effects"). Add an assertion that root handlers are unchanged.
7. `worker/worker.py:15-21` and `api/src/queue/publisher.js:4-10`: the queue names and backoff numbers are copied across two languages, and only comments tie them together. A contract test that checks both against one shared source, or at least lists the expected values, would catch drift before the broker returns `PRECONDITION_FAILED`.

## Follow-up (after review)

Fixed:

- MUST-FIX 1 - Applied during /validate. `worker/worker.py` now checks `jobId` with `uuid.UUID(job_id)` in the parse step, so a non-UUID `jobId` is nacked with `requeue=False` and dead-letters instead of reaching `claim`. `worker/tests/test_worker_unit.py` uses UUID job ids and adds `"not-a-uuid"` and `""` cases to `test_malformed_body_nacks_without_requeue`.
- NICE-TO-HAVE 2 - Resolved by MUST-FIX 1: only a valid UUID `job_id` reaches the log line.
- NICE-TO-HAVE 5 - `test_main_empty_rabbitmq_url` now patches `pika.BlockingConnection` with a guard, like `test_main_requires_rabbitmq_url`.
- NICE-TO-HAVE 6 - `test_import_has_no_side_effects` now asserts the root logger's handlers are unchanged after the import, so `logging.basicConfig` was not called.
- `specs/f4-3/design.md` - `handle_message` step 1 and the "Malformed message body" row of the Error handling table now cover the UUID check.

Kept as is:

- NICE-TO-HAVE 1 - Ignoring `db.complete()`'s result. f6-1 logs the `complete()` outcome.
- NICE-TO-HAVE 3 - The default `logging.basicConfig` format.
- NICE-TO-HAVE 4 - The module-level `sys.modules["model"]` stub in `worker/tests/test_worker_unit.py`.
- NICE-TO-HAVE 7 - The constants copied between `worker/worker.py` and `api/src/queue/publisher.js`.
