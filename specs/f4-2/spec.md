# f4-2 Worker state transitions in SQL

## Goal

Write `worker/db.py` with `claim(job_id)` and `complete(job_id, label, score)`.

## Scope

- psycopg 3: add `psycopg[binary]` to `worker/requirements.txt`, so no system libpq is needed.
- Use the connect, execute and commit API as documented for the installed psycopg version.
- The connection string comes from `DATABASE_URL`.
- Parameterised queries (`%s`) only; never build SQL with string formatting.
- Status values are literals in the SQL text, e.g. `status = 'processing'`.
- Only roadmap columns, in snake_case.
- `claim(job_id)` sets `status = 'processing'`, `attempts = attempts + 1`, `started_at = now()`.
- `complete(job_id, label, score)` sets `status = 'done'`, `label`, `score`, `completed_at = now()`.
- Each function commits its own transaction and reports whether a row changed.

## Out of scope

- `CREATE TABLE` or any schema change (Prisma owns the schema)
- Queue code
- Model code

## Files

- `worker/db.py` (create)
- `worker/requirements.txt` (edit: add psycopg)

## Acceptance criteria

With the API running, using the shell setup from `CLAUDE.md`:

```sh
R=$(post); echo "$R"; ID=$(echo "$R" | jid)
(cd worker && python -c "import db,sys; print(db.claim(sys.argv[1]))" $ID)
q "SELECT status, attempts, started_at IS NOT NULL FROM jobs WHERE id='$ID';"
```

- `claim` reports one row changed.
- The query shows `processing`, `1`, `t`.
- `complete` then sets `status` to `done`, and sets `label`, `score` and `completed_at`.
