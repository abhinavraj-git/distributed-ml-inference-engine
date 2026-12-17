# f4-2 Tasks: Worker state transitions in SQL

/tasks and /build must not start the API, touch the database, run the acceptance checks, or write or run pytest. /validate does that.

- [x] 1. Append `psycopg[binary]>=3.3,<3.4` to `worker/requirements.txt`, keeping the existing three lines unchanged. Files: `worker/requirements.txt`
- [x] 2. Install and confirm:
  - Run `~/venvs/ie-model/bin/pip install -r worker/requirements.txt` (exits by itself).
  - Run `~/venvs/ie-model/bin/python -c "import psycopg; print(psycopg.__version__)"` and confirm 3.3.x.
  Files: none
- [x] 3. Confirm against the installed psycopg 3.3 docs or source, without guessing:
  - `psycopg.connect(conninfo)` accepts a `postgresql://` URL.
  - `Connection.execute(query, params)` returns a cursor whose `rowcount` is the number of rows the `UPDATE` changed.
  - `with conn:` commits on a clean exit, rolls back on an exception and closes the connection.
  - A Python `str` bound with `%s` compares with the `uuid` column `id` without an explicit cast.
  Files: none (read-only)
- [x] 4. Create `worker/db.py` with `import os`, `import psycopg` and `_connect()`:
  - Read `os.environ.get("DATABASE_URL")`; raise `RuntimeError("DATABASE_URL is not set")` if it is missing or empty.
  - Return `psycopg.connect(url)`.
  - Nothing connects at import time.
  Files: `worker/db.py`
- [x] 5. Add `claim(job_id) -> bool` to `worker/db.py`:
  - Inside `with _connect() as conn:`, run `cur = conn.execute(...)` with the one statement `UPDATE jobs SET status = 'processing', attempts = attempts + 1, started_at = now() WHERE id = %s` and params `(job_id,)`.
  - Return `cur.rowcount == 1` from inside the block, so the commit happens on exit before the caller gets the result.
  Files: `worker/db.py`
- [x] 6. Add `complete(job_id, label, score) -> bool` to `worker/db.py`:
  - Inside `with _connect() as conn:`, run `cur = conn.execute(...)` with the one statement `UPDATE jobs SET status = 'done', label = %s, score = %s, completed_at = now() WHERE id = %s` and params `(label, score, job_id)`.
  - Return `cur.rowcount == 1` from inside the block, as in `claim`.
  Files: `worker/db.py`
- [x] 7. Check `worker/db.py` against the design rules:
  - Only `%s` placeholders, with no f-strings, `%` or `.format` on SQL.
  - Status values `'processing'` and `'done'` are literals in the SQL text.
  - snake_case columns only (`started_at`, `completed_at`), never `startedAt` or `completedAt`.
  - Exactly one `UPDATE` per transition, with no `SELECT`, `CREATE TABLE`, `RETURNING` or status guards.
  - No `try`/`except`, no pika, no model import and no module-level connection.
  Files: `worker/db.py`
