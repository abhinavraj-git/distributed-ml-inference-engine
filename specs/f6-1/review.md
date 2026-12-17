# f6-1 Review

Scope: uncommitted changes on `feature/f6-1` (`worker/db.py`, `worker/worker.py`, updated tests, new `worker/tests/test_f6_1_*.py`), checked against `specs/f6-1/design.md`, `specs/f6-1/spec.md`, `CLAUDE.md`, and `SCOPE.md`.

The SQL, the commit placement, the order of operations, the log names, and the single comment all match the design. CLAUDE.md hard rules 3 (never ack before the DB commit) and 4 (never `requeue=True`) are met. The grep audit shows `conn.commit()` at `db.py:23` and `db.py:37`, `basic_ack` at `worker.py:81` and `worker.py:92` (each after the call that commits), `basic_nack` only with `requeue=False` (`worker.py:76`), and `auto_ack` only as `auto_ack=False` (`worker.py:107`).

## MUST-FIX

None.

## NICE-TO-HAVE

- `worker/worker.py:80`: The `claim() == False` branch covers two cases: the job is already done, and the job id does not exist. Both are logged as `duplicate_skipped`. The old `job not found` warning is gone, so an orphaned message (published without a row) now looks like a normal duplicate. The spec allows this, but the log name is misleading. A separate distinguishing log, or a note in the design, would make debugging easier.
- `worker/worker.py:84-92`: The `job done ... label=...` log line was removed (as the tasks require). The success log no longer includes the label. Consider adding `label=%s` to `result_written` to keep observability.
- `worker/worker.py:79` / `worker/db.py:18`: The claim guard allows `processing`, so two concurrent deliveries of the same job can both claim it, and both run `predict` and bump `attempts`. Only `complete` (`db.py:32`) stops the double write. That is correct, but the design's Context says "only one worker can pass it", which is true only for `complete`. Clarify the wording in `design.md`.
- `worker/db.py:22-24` and `worker/db.py:36-38`: The two functions repeat the same `fetchone() is not None` / `commit()` / `return` tail. A small `_update_returning(sql, params) -> bool` helper would remove the duplication. The design asks for the explicit `conn.commit()` to be visible to the grep, and a helper keeps it visible.
- `worker/tests/test_db_unit.py:14-15`: `FakeCursor.fetchone` derives its result from `rowcount`. That fake attribute no longer matches anything the production code reads. Rename it to `row`/`changed` so the fake reflects the new contract.
- `worker/tests/test_db_unit.py:75-82` vs `worker/tests/test_f6_1_db_unit.py`: The SQL shape assertions and the fake psycopg connection are now duplicated across two unit test modules, and `test_worker_unit.py` / `test_f6_1_worker_unit.py` each define their own `FakeChannel`. Move the shared fakes into `worker/tests/conftest.py`.
- `worker/tests/test_f6_1_db_integration.py:36`: The integration test hard-codes the `"JobStatus"` enum type name and the `api_key` column. Both are owned by the Prisma schema (hard rule 1). It works, but it breaks silently if the schema is renamed. A short comment pointing to `api/prisma/schema.prisma` would help.

## Follow-up (after review)

### Fixed

- `specs/f6-1/design.md` Context: the "only one worker can pass it" wording now says the following. The guard in `complete` means only one worker can write the result. `claim` also accepts `processing`, so a redelivered job can be claimed twice. `complete` stops the second write.

### Kept as is

- The six other NICE-TO-HAVE items: the `duplicate_skipped` log on the not-found case, the label missing from `result_written`, the repeated `fetchone`/`commit` tail, the `FakeCursor.rowcount` fake, the duplicated test fakes, and the hard-coded schema names in the integration test.

### Final tests

- Worker: 78 passed with `DATABASE_URL`; 65 passed and 13 skipped without it.
- API: 7 suites, 42 passed, 18 skipped.
