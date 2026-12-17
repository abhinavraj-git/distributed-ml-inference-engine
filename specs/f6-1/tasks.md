# f6-1 Tasks

- [x] 1. In `claim`, change the SQL to `WHERE id = %s AND status IN ('queued', 'processing') RETURNING id`. Set `changed = cur.fetchone() is not None`, call `conn.commit()`, then return `changed`. Keep `-> bool`. Files: `worker/db.py`
- [x] 2. In `complete`, change the SQL to `WHERE id = %s AND status <> 'done' RETURNING id`. Set `changed = cur.fetchone() is not None`, call `conn.commit()`, then return `changed`. Keep `-> bool`. Files: `worker/db.py`
- [x] 3. In `handle_message`, when `db.claim` returns False, log `duplicate_skipped job_id=...`, call `basic_ack`, and return. This replaces the not-found `basic_nack`. Files: `worker/worker.py`
- [x] 4. In `handle_message`, store the return value of `db.complete`. Log `result_written job_id=...` when it is True and `duplicate_skipped job_id=...` when it is False. Remove the old `job done` log line. Files: `worker/worker.py`
- [x] 5. Replace the existing ack comment with one comment explaining why the ack comes last. If the ack comes before the commit, a crash loses the job. If it comes after, the worst case is a redelivery, and the guarded SQL makes that harmless. Files: `worker/worker.py`
- [x] 6. Read through the code (do not run anything) and confirm four things. Every `basic_ack` comes after the db call that commits. The skip path acks. Every `basic_nack` uses `requeue=False`. The only `auto_ack` is `auto_ack=False`. Files: `worker/db.py`, `worker/worker.py`
