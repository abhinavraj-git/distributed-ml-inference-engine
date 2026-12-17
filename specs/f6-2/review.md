# f6-2 Review

Scope: `git diff main` plus uncommitted changes (`.env.example`, `PROGRESS.md`, `worker/db.py`, `worker/worker.py`, `worker/tests/test_worker_unit.py`, new `worker/tests/test_f6_2_*.py`), checked against `specs/f6-2/design.md`, `specs/f6-2/spec.md` and the hard rules in `CLAUDE.md`.

Hard rules:
- Write job before publish: holds. `republish` only re-sends a job whose row already exists.
- Never ack before DB commit: holds. On retry, `claim` has already committed. On dead-letter, `mark_failed` commits before `basic_nack`. On success, `complete` commits before the final ack.
- Never `requeue=True`: holds. Both nacks (`worker/worker.py:112`, `worker/worker.py:135`) pass `requeue=False`.

Design match: `CONNECT_MAX_ATTEMPTS`, `MAX_ATTEMPTS`, `maybe_fail`, `get_attempt`, `decide`, `republish`, `handle_failure`, the `handle_message` try/except/ack layout and `db.mark_failed` all match `design.md` exactly. Nothing publishes to `DLX`/`DLQ` directly. The narrowing of `test_exceptions_propagate_without_ack_or_nack` to `claim` is intentional and correct.

## MUST-FIX

(none)

## NICE-TO-HAVE

- `worker/worker.py:111`: `f"{type(err).__name__}: {err}"` writes `str(err)` to `jobs.error`. The comment at `worker/worker.py:28` says `str(err)` may carry credentials and must never be logged. If `db.complete` raises a psycopg `OperationalError`, libpq messages can include the host, port and user. Design specifies this format, so it is not a deviation. Consider truncating it or stripping DB/AMQP error text, or at least add a comment explaining why storing it is acceptable here.
- `worker/worker.py:111`: the `bool` returned by `db.mark_failed` is ignored. If it is `False` (row already `done`, e.g. a duplicate copy left by a crash between republish and ack), the message is still nacked to the DLQ and logged as `job_dead_lettered`. That is harmless, but the DLQ then holds a job that succeeded. Consider logging the no-op distinctly.
- `worker/worker.py:102-119`: the two `log.warning` calls differ only in the event name. A small shared helper, or one call after the branch with an `outcome` variable, would remove the duplication.
- `worker/worker.py:25`: `int(os.environ["MAX_ATTEMPTS"])` raises `ValueError` at import if the value is non-numeric or empty, and allows `0` or negative values, which dead-letter on the first failure. Failing fast is reasonable, but a clear error message or a `>= 1` check would make misconfiguration easier to diagnose.
- `worker/worker.py:71-75`: `get_attempt` accepts `True` (becomes `1`) and values `<= 0` from the header. This is harmless because `decide` still terminates as the header increments. Optionally clamp to `max(1, n)`.
- `worker/worker.py:1`: the module docstring still reads `claim -> predict -> complete -> ack`. It should mention the retry/dead-letter path.
- `worker/tests/test_worker_unit.py:250-258`: after narrowing to `["claim"]`, the `elif where == "complete"` and `else` (predict) branches are dead code. Drop the parametrize and the unused branches.
- `specs/f6-2/tasks.md:25` says only `/validate` writes pytest files, but `worker/tests/test_f6_2_db_unit.py` and `worker/tests/test_f6_2_worker_unit.py` are in this change set. Confirm they came from `/validate` and not `/build`.

## Follow-up (after review)

### Fixed

None.

### Kept as is

All seven NICE-TO-HAVE items:

1. The error text stored in `jobs.error` can include database details. The design specifies this format.
2. The `mark_failed` result is ignored.
3. The two warning logs in `handle_failure` are duplicated.
4. `MAX_ATTEMPTS` is not range-checked.
5. `get_attempt` is not clamped.
6. The module docstring is out of date.
7. The narrowed test has dead branches.

### Tests

- Worker: 151 passed with `DATABASE_URL` set (138 passed and 13 skipped without it).
- API: 7 suites, 42 passed and 18 skipped.
- End-to-end acceptance: the `__FAIL__` job ended `failed | 3 | RuntimeError: injected failure`, and `inference.jobs.dlq` held 1 message.

The two `test_f6_2_*` test files were written by `/validate`, not `/build`.
