# f8-3 The chaos test

## Goal

Write `scripts/chaos.js`. It submits 1,000 jobs while it kills workers, then checks that every job finished with exactly one result.

## Scope

- Use only Node 24 built-ins (`fetch`, `child_process`).
- Read the API key from `$H`. `$H` holds the full header line, for example `X-API-Key: demo-key-1`.
- Read the start time from the database clock (`SELECT now()` through psql). Count only jobs created after it.
- Submit 1,000 jobs with the API key from `$H`.
- Every 5 seconds, `docker kill` one random worker container, then bring the worker count back to 3.
- Keep running until every job is `done` or `failed`, or until a timeout passes.
- Run all SQL through `docker compose exec postgres psql`.
- Count the `result_written` log lines for each jobId. Each count must be exactly 1.
- Print done, failed, written-twice and `SUM(attempts)`.
- Exit 1 unless done = 1000, failed = 0, written twice = 0 and `SUM(attempts)` > 1000.
- Never invent or estimate a number.

## Out of scope

- Any file other than `scripts/chaos.js`.
- npm dependencies.

## Files

- `scripts/chaos.js` (create)

## Acceptance criteria

1. Raise `RATE_LIMIT_PER_MIN` in `.env` and recreate `api`.
2. `docker compose up -d --build --scale worker=3`
3. `node scripts/chaos.js; echo exit=$?` prints 1000/1000 done, 0 failed, 0 written twice, `SUM(attempts)` above 1000 and `exit=0`.
4. `q 'SELECT status, count(*) FROM jobs GROUP BY status;'` gives the same counts.
5. Restore `RATE_LIMIT_PER_MIN` afterwards.
