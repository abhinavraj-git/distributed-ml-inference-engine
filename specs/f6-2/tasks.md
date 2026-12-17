# f6-2 Tasks

- [x] 1. Add `TEST_HOOKS=0` to `.env.example`. (`.env.example`)
- [x] 2. Add `mark_failed(job_id, error) -> bool`. It sets only `status = 'failed'` and `error`, guarded by `status <> 'done'`, commits, and returns whether a row changed. (`worker/db.py`)
- [x] 3. Rename the connect-retry constant `MAX_ATTEMPTS` to `CONNECT_MAX_ATTEMPTS` and update `connect_with_retry`. (`worker/worker.py`)
- [x] 4. Add the module-level `MAX_ATTEMPTS = int(os.environ.get("MAX_ATTEMPTS", "3"))`. (`worker/worker.py`)
- [x] 5. Add `maybe_fail(text)`. It reads `TEST_HOOKS` at call time and raises `RuntimeError("injected failure")` only when the value is `"1"` and `text == "__FAIL__"`. (`worker/worker.py`)
- [x] 6. Add `get_attempt(properties)`. It returns the int `x-attempt` header, or `1` if the header is missing or invalid, and never raises. (`worker/worker.py`)
- [x] 7. Add the pure `decide(attempt, max_attempts)`. It returns `"retry"` if `attempt < max_attempts`, else `"dead_letter"`. (`worker/worker.py`)
- [x] 8. Add `republish(ch, body, attempt)`. It publishes the same body to the default exchange with routing key `JOBS_QUEUE`, `delivery_mode=2`, `content_type="application/json"` and `x-attempt` set to `attempt + 1`. (`worker/worker.py`)
- [x] 9. Add `handle_failure(ch, method, properties, body, job_id, err)`. (`worker/worker.py`)
  - Retry: `republish`, then ack.
  - Dead-letter: `db.mark_failed`, then `basic_nack(requeue=False)`.
  - Log one line per branch.
- [x] 10. Restructure `handle_message`. (`worker/worker.py`)
  - The `try` holds only `maybe_fail(text)`, `predict` and `complete`.
  - `except Exception` calls `handle_failure`, then returns.
  - The final `basic_ack` moves outside the `try`.
  - The malformed and claim paths stay unchanged.
- [x] 11. Check that no `requeue=True` appears and that nothing publishes to `DLX` or `DLQ` directly. (`worker/worker.py`)

Acceptance checks, starting services, and writing or running pytest belong to `/validate` only.
