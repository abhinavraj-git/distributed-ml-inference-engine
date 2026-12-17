# f8-3 Design: scripts/chaos.js

## Context
f8-3 needs a chaos test. It sends real SIGKILLs to workers while 1,000 jobs are running and proves that every job finished exactly once. The design is written to `specs/f8-3/design.md` after approval. The only new file is `scripts/chaos.js`. It uses Node 24 built-ins only: `fetch` and `node:child_process`.

Facts from the code that the design depends on:
- The worker logs `result_written job_id=<uuid>` only when `db.complete` changes a row (`worker/worker.py:167`). It runs `prefetch_count=1` and `basicConfig(level=INFO)`.
- `db.claim` increments `attempts` and can re-claim a job in `processing` (`worker/db.py:13`). A kill during a job therefore produces a redelivery with `attempts > 1`.
- `worker` has no `container_name` and uses `restart: unless-stopped`. It is scaled with `--scale worker=N`.
- The `jobs` table has `status`, `attempts`, `api_key` and `created_at` (`api/prisma/schema.prisma`).
- `POST /jobs` returns 202 `{jobId}`. It returns 429 when rate-limited and 503 under backpressure.

## Modules
One CommonJS file, `scripts/chaos.js`. It needs `node:child_process` (`execFileSync`) and the global `fetch`. It has no npm dependencies.

Constants: `TOTAL = 1000`, `KILL_INTERVAL_MS = 5000`, `WORKERS = 3`, `CONCURRENCY = 20` (submissions in flight), and `TIMEOUT_MS`. `TIMEOUT_MS` comes from env `CHAOS_TIMEOUT_S` and defaults to 900 s. `API` comes from env `API` and defaults to `http://localhost:3000`. The body is the same text the smoke test uses.

## Functions
- `parseHeader(h)`: splits `$H` at the first `:` into `[name, value]`, trimming both. It throws if `$H` is unset or has no colon or no value.
- `sh(cmd, args)`: `execFileSync(cmd, args, {encoding:'utf8', maxBuffer: 256 MB})`. It returns stdout and lets errors throw.
- `sql(query)`: runs `docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -tA -F "|" -c "$1"' _ <query>`. Credentials come from the container's own env, so the script needs no defaults. It returns trimmed rows.
- `dbNow()`: `sql("SELECT now()::text")`. This is the start time from the DB clock.
- `submitAll(header)`: submits `TOTAL` POSTs through a pool of `CONCURRENCY` workers. It collects `jobId` from 202 responses and counts non-202 responses by status code. Nothing is retried.
- `workerIds()`: `docker compose ps -q worker` (running containers only).
- `killOne()`: picks a random id from `workerIds()` and runs `docker kill <id>`. It returns the id, or null if no worker is running.
- `restore()`: `docker compose up -d --no-deps --no-recreate --scale worker=3 worker`. This restarts killed containers instead of creating new ones, so their logs are kept.
- `statusCounts(start)`: `SELECT status, count(*) FROM jobs WHERE created_at > '<start>' GROUP BY status`. The result goes into a map, and a missing status counts as 0.
- `sumAttempts(start)`: `SELECT COALESCE(SUM(attempts),0) FROM jobs WHERE created_at > '<start>'`.
- `writtenCounts(ids)`: `docker compose logs --no-color --no-log-prefix worker` piped through the regex `/result_written job_id=([0-9a-f-]{36})/g`. It counts matches per id, but only for ids in the submitted set, so older runs are ignored. It returns `{twice: ids with count > 1, zero: ids with count 0}`.
- `main()`: runs the order below.

## Order of operations
1. Parse `$H`. On failure, exit 1 with a message.
2. `start = dbNow()`.
3. Start the chaos timer with `setInterval(KILL_INTERVAL_MS)`. Each tick runs `killOne()` then `restore()` and logs `killed <id>`. A guard flag stops ticks from overlapping. Chaos starts before submission ends, so kills land while jobs are being processed.
4. `submitAll()`. If accepted ≠ 1000, stop the timer, `restore()`, print the accepted count and the non-202 counts per status, then exit 1.
5. Poll once per tick with `statusCounts(start)` until `done + failed === 1000` or `TIMEOUT_MS` passes since start.
6. Stop the timer, `restore()`, then read the final `statusCounts`, `sumAttempts` and `writtenCounts`. Every number comes from these queries or the logs and nothing is estimated.
7. Print:
   ```
   done: <n>/1000
   failed: <n>
   written twice: <n>
   SUM(attempts): <n>
   ```
   Also print `written zero: <n>`, because each count must be exactly 1, and `timed out` if the timeout was hit.
8. Exit 0 only if done = 1000, failed = 0, written twice = 0, written zero = 0 and SUM(attempts) > 1000. Otherwise exit 1.

## Error handling
- Every `sh`/`sql` failure inside `main` is caught at the top level. The script prints the command's stderr, stops the timer, makes a best-effort `restore()` and exits 1. It never prints a substitute number.
- A failure inside a chaos tick (kill or restore) is logged and the tick ends. The next tick retries, so a kill race on a container that is already dying does not abort the run.
- A `fetch` network error counts as a non-202 under the label `network`.
- On timeout the script still prints the real final counts and exits 1.
- A trailing restore always leaves 3 workers running.

## Acceptance criteria
1. Raise `RATE_LIMIT_PER_MIN` and recreate the api. This is a manual step. With the limit raised, all 1,000 POSTs return 202. Step 4 fails loudly if they do not.
2. `docker compose up -d --build --scale worker=3`. `restore()` uses the same service name and scale.
3. `node scripts/chaos.js; echo exit=$?`. Steps 7 and 8 print done/failed/written twice/SUM(attempts) and set the exit code exactly as the spec says. SIGKILLs during processing cause re-claims, which pushes SUM(attempts) above 1000.
4. `q 'SELECT status, count(*) FROM jobs GROUP BY status;'` should agree, because the script's counts come from the same table with the same GROUP BY, limited to `created_at > start`.
5. Restore the limit. This is a manual step.

Per the constraints, /tasks and /build must not start containers, run docker compose, chaos.js, sleep or curl, and must not write or run tests. Only /validate runs the acceptance steps.
