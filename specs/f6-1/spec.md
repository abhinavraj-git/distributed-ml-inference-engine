# f6-1 Idempotent claim/complete and ack-after-commit audit

## Goal

Make `claim` and `complete` idempotent and audit every ack path in the worker.

## Scope

- `claim` changes a row only if its status is `queued` or `processing`, and tells the caller when nothing changed.
- If `claim` changed nothing (job already done), the worker acks and skips.
- `complete` changes a row only if its status is not `done`.
- The worker logs `result_written` with the jobId when `complete` changed a row, and `duplicate_skipped` when it did not.
- Queries are parameterised, and the status literals are written in the SQL.
- `claim` and `complete` keep their `-> bool` signatures.
- Audit the success, skip and error paths:
  - `basic_ack` comes after the commit it depends on.
  - The skip path acks.
  - No `auto_ack`.
  - Any `basic_nack` uses `requeue=False`.
- Add one comment explaining why the ack comes last.

## Out of scope

- Anything not listed under Scope.

## Files

- `worker/db.py` (edit)
- `worker/worker.py` (edit)

## Acceptance criteria

1. On a job the workers already finished, `(cd worker && ~/venvs/ie-model/bin/python -c "import db,sys; print(db.complete(sys.argv[1],'X',0.5))" $ID)` reports no change.
2. `q "SELECT status, label, completed_at FROM jobs WHERE id='$ID';"` still shows the original label and `completed_at`, not `'X'`.
3. `grep -n -E "basic_ack|basic_nack|auto_ack|commit" worker/*.py` shows every ack after its commit.
