# f4-2 Design: Worker state transitions in SQL

## Context

The worker needs to record job state changes in Postgres: `claim` when it starts on a job and `complete` when it has a result. f4-3 (the consume loop) will call these before acking a message (hard rule 3: never ack before the DB commit). Prisma owns the schema (hard rule 1), so this module only issues `UPDATE`s against the existing `jobs` table. This step only writes `specs/f4-2/design.md`. No code is written.

## Modules

| Module | Change |
|---|---|
| `worker/db.py` | **Create.** `_connect()`, `claim(job_id)`, `complete(job_id, label, score)`. |
| `worker/requirements.txt` | **Edit.** Add `psycopg[binary]>=3.3,<3.4`. |

There is no existing DB code in `worker/` to reuse. Column names come from `api/prisma/schema.prisma` (`@map`): `id`, `status`, `label`, `score`, `attempts`, `started_at`, `completed_at`. `status` is the Postgres enum `"JobStatus"`, so string literals such as `'processing'` cast implicitly.

## `worker/requirements.txt`

```
--extra-index-url https://download.pytorch.org/whl/cpu
torch>=2.15,<2.16
transformers>=5.24,<5.25
psycopg[binary]>=3.3,<3.4
```

The `[binary]` extra ships its own libpq, so no system libpq is needed (macOS or the f5-1 Docker image).

## Functions (in `worker/db.py`)

- **`_connect()`**:
  - Reads `os.environ.get("DATABASE_URL")`; raises `RuntimeError("DATABASE_URL is not set")` if missing or empty.
  - Returns `psycopg.connect(url)`.
- **`claim(job_id) -> bool`**: one statement:
  ```sql
  UPDATE jobs
     SET status = 'processing', attempts = attempts + 1, started_at = now()
   WHERE id = %s
  ```
- **`complete(job_id, label, score) -> bool`**: one statement:
  ```sql
  UPDATE jobs
     SET status = 'done', label = %s, score = %s, completed_at = now()
   WHERE id = %s
  ```
- Both use `with _connect() as conn:` then `cur = conn.execute(sql, params)` and return `cur.rowcount == 1`.
  - In psycopg 3, a `Connection` used as a context manager commits on a clean exit, rolls back on an exception and closes the connection. That gives each function its own transaction. /build confirms this, and the `Connection.execute` / `Cursor.rowcount` API, against the installed psycopg 3.3 docs and source, and does not guess.
- Rules:
  - Only `%s` placeholders. No f-strings, `%` or `.format` on SQL.
  - Status values are literals in the SQL text.
  - snake_case column names only. Never `startedAt`, `completedAt` or other Prisma camelCase names.
  - Exactly one `UPDATE` per transition. No `SELECT` first, no `CREATE TABLE`, no `RETURNING` needed.
  - No status guards in `WHERE` (idempotent claim/complete is f6-1).
  - No pika, no model import, no connection at import time.

## Order of operations

1. `import db` imports `psycopg` only. Nothing connects.
2. `claim(id)` opens a connection, runs the one `UPDATE`, reads `rowcount`, commits on context exit, closes, and returns `True` when one row changed.
3. `complete(id, label, score)` does the same with its own `UPDATE`.
4. f4-3 will call `claim` → `model.predict` → `complete` → ack, in that order.

## Error handling

| Case | Result |
|---|---|
| `DATABASE_URL` unset or empty | `RuntimeError` from `_connect()`. |
| Connection fails | `psycopg.OperationalError` propagates. |
| `job_id` not a valid UUID | Postgres raises `psycopg.errors.InvalidTextRepresentation`. The context manager rolls back, and the error propagates. |
| No row with that id | Nothing changes; the function returns `False`. |
| Any SQL error | Rolled back by the context manager and re-raised; nothing is committed. |

The module never catches errors: the consume loop (f4-3, f6-2) decides whether to retry or dead-letter.

## How each acceptance criterion is met

- **`claim` reports one row changed:** `post` creates a queued job. `claim(ID)` updates exactly that row, so `rowcount == 1` and it prints `True`.
- **The query shows `processing`, `1`, `t`:** the `UPDATE` sets `status = 'processing'`, raises `attempts` from its default 0 to 1, and sets `started_at = now()`. The commit happens before the function returns, so `q` from another session sees it.
- **`complete` sets `done`, `label`, `score`, `completed_at`:** its single `UPDATE` sets all four, and commits the same way.

## Verification

**Run by /validate only. /tasks and /build must not start the API, touch the database, run the acceptance checks, or write or run pytest.**

- /build: `~/venvs/ie-model/bin/pip install -r worker/requirements.txt` (exits by itself), then `python -c "import psycopg; print(psycopg.__version__)"` to confirm 3.3.x is installed.
- /validate: start the API and infrastructure, export `DATABASE_URL`, run the spec's acceptance commands with the `CLAUDE.md` shell setup, then call `complete(ID, 'POSITIVE', 0.99)` and check `SELECT status, label, score, completed_at IS NOT NULL` shows `done`, `POSITIVE`, `0.99`, `t`. pytest arrives with the first worker tests in this feature.
- /validate owns `worker/tests/`: its test-writer writes the worker pytest tests there, and its test-runner runs them. /tasks and /build never touch `worker/tests/`.
