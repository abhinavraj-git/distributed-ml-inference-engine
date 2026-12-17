# f6-1 Design: idempotent claim/complete and ack-after-commit audit

## Context

RabbitMQ delivers at least once, so a job can reach a worker after it is already `done` (redelivery, or a duplicate publish). Today `claim` and `complete` in `worker/db.py` update by `id` only, so a duplicate overwrites `label`/`completed_at` and bumps `attempts`. The guard moves into the `WHERE` clause with `RETURNING id`. The guard in `complete` means only one worker can write the result. `claim` also accepts `processing`, so a redelivered job can be claimed twice; `complete` stops the second write. In `worker/worker.py`, an already-done job is acked and skipped, and the ack stays last.

Constraints: the guard is in `WHERE ... RETURNING id`; ack only after commit. `/tasks` and `/build` do not run acceptance checks, start services, or write/run pytest. That is `/validate`'s job.

## Modules

- `worker/db.py`: guarded SQL, explicit commit.
- `worker/worker.py`: skip path, `result_written` / `duplicate_skipped` logs, ack audit and the one comment.

## Functions

### `db.claim(job_id) -> bool`
```sql
UPDATE jobs
SET status = 'processing', attempts = attempts + 1, started_at = now()
WHERE id = %s AND status IN ('queued', 'processing')
RETURNING id
```
- `changed = cur.fetchone() is not None`
- `conn.commit()`, then `return changed`.
- `False` means nothing changed: the job is already `done` or does not exist.

### `db.complete(job_id, label, score) -> bool`
```sql
UPDATE jobs
SET status = 'done', label = %s, score = %s, completed_at = now()
WHERE id = %s AND status <> 'done'
RETURNING id
```
- Same pattern: `fetchone()`, explicit `conn.commit()`, then return `changed`.

Both functions use parameterised values (`%s`) only, with status literals written in the SQL. The explicit `conn.commit()` makes the commit visible to the grep audit; the `with` block still closes the connection.

### `worker.handle_message` (edited)
1. Parse/validate the message. If it is malformed: `basic_nack(requeue=False)` (unchanged).
2. `if not db.claim(job_id)`: log `duplicate_skipped job_id=...`, then `basic_ack`, then return. This replaces the current not-found nack; the spec treats "claim changed nothing" as ack-and-skip.
3. `result = model.predict([text])[0]`
4. `written = db.complete(job_id, label, score)`. The commit happens inside the call.
5. If `written` is true, log `result_written job_id=...`; otherwise log `duplicate_skipped job_id=...`.
6. The one comment: ack last, because the broker forgets the message once it is acked. Acking before the commit could lose the job on a crash. Acking after the commit can at worst redeliver it, and the guarded SQL makes that harmless.
7. `ch.basic_ack(delivery_tag=tag)`

### `worker.main`
Unchanged: `auto_ack=False`, `prefetch_count=1`.

## Order of operations (per message)
validate → claim (commit) → [skip: ack] → predict → complete (commit) → log → ack.

## Error handling
- Malformed message: `basic_nack(requeue=False)` goes to the DLQ (unchanged).
- Claim changed nothing: ack and skip, no nack.
- DB or model exception: not caught. The callback raises, no ack is sent, and the broker redelivers when the channel closes. The guarded SQL makes that retry safe. Retry limits and DLQ routing for this case belong to f6-2.
- No `requeue=True` anywhere, no `auto_ack=True`.

## Acceptance criteria
1. `db.complete(ID,'X',0.5)` on a done job: `WHERE status <> 'done'` matches no row, `RETURNING` gives no row, and the call prints `False`.
2. The `q SELECT ...` row is unchanged: no row was updated, so the original `label` and `completed_at` remain.
3. The grep audit lists `conn.commit()` in `db.py` inside `claim`/`complete`. In `worker.py`, each `basic_ack` comes after the `db.claim` / `db.complete` call that commits; `basic_nack` only appears with `requeue=False`; `auto_ack` only appears as `auto_ack=False`.

## Verification (done by /validate only)
Run the three acceptance commands from the spec against a job the stack has already finished.

## Next step
After approval, write this design to `specs/f6-1/design.md`. No code.
