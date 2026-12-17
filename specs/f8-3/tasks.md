# f8-3 Tasks

/build must not start containers, run docker compose, run chaos.js, use sleep or curl, or write or run tests. /validate runs the acceptance steps.

- [x] 1. Create the file skeleton: a CommonJS header comment, `require('node:child_process')`, and the constants `TOTAL`, `KILL_INTERVAL_MS`, `WORKERS`, `CONCURRENCY`, `TIMEOUT_MS` (from `CHAOS_TIMEOUT_S`, default 900 s), `API` (default `http://localhost:3000`) and the request body. Files: `scripts/chaos.js`
- [x] 2. Add `parseHeader(h)`: split `$H` at the first `:` and trim both parts. Throw if `$H` is unset, has no colon or has no value. The error message must not include the value of $H. Files: `scripts/chaos.js`
- [x] 3. Add `sh(cmd, args)` using `execFileSync` with utf8 encoding and a 256 MB maxBuffer. Files: `scripts/chaos.js`
- [x] 4. Add `sql(query)`: run `docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -tA -F "|" -c "$1"' _ <query>` and return the trimmed rows. Files: `scripts/chaos.js`
- [x] 5. Add `dbNow()`, `statusCounts(start)` (a status→count map where a missing status is 0) and `sumAttempts(start)`. All three filter on `created_at > start`. Files: `scripts/chaos.js`
- [x] 6. Add `submitAll(header)`: a pool of `CONCURRENCY` that sends `TOTAL` POSTs to `/jobs`. Collect `jobId` from each 202 and count non-202 responses by status code, with `network` for fetch errors. No retries. Files: `scripts/chaos.js`
- [x] 7. Add `workerIds()` (`docker compose ps -q worker`), `killOne()` (random `docker kill`; returns the id or null) and `restore()` (`docker compose up -d --no-deps --no-recreate --scale worker=3 worker`). Files: `scripts/chaos.js`
- [x] 8. Add `writtenCounts(ids)`: read `docker compose logs --no-color --no-log-prefix worker`, apply the regex `result_written job_id=<uuid>`, and count matches only for submitted ids. Return `{twice, zero}`. Files: `scripts/chaos.js`
- [x] 9. Add the chaos timer: `setInterval(KILL_INTERVAL_MS)` with a guard flag against overlapping ticks. Each tick runs kill then restore, logs `killed <id>`, and logs any tick error without aborting the run. Files: `scripts/chaos.js`
- [x] 10. Add `main()` steps 1–5: parse `$H`, read `start`, start the timer, call `submitAll`. If accepted ≠ 1000, stop the timer, restore, print the accepted count and the non-202 counts, and exit 1. Otherwise poll `statusCounts` each tick until done + failed = 1000 or the timeout passes. Files: `scripts/chaos.js`
- [x] 11. Add `main()` steps 6–8: stop the timer, restore, read the final counts, sum of attempts and written counts. Print `done: n/1000`, `failed`, `written twice`, `written zero`, `SUM(attempts)`, and `timed out` if it applies. Exit 0 only when every condition passes. Files: `scripts/chaos.js`
- [x] 12. Add a top-level catch that prints the error and its stderr, stops the timer, makes a best-effort restore and exits 1. Never print $H or the API key anywhere. Files: `scripts/chaos.js`
