# f10-2 Tasks

- [x] 1. Edit the worker `environment:` to use `<<: *app-env` plus `MAX_BATCH_SIZE: ${MAX_BATCH_SIZE:?MAX_BATCH_SIZE must be set in .env}`. Change nothing else, and do not edit `.env`. Files: `docker-compose.yml`
- [x] 2. Write `report.js`:
  - `parseStart` (ISO 8601 regex plus `Date.parse` check)
  - `SQL` (the spec query plus the p95 line, with `:'start'::timestamptz`)
  - `runQuery` (`docker compose exec -T postgres` psql, SQL on stdin, start time as `-v start`)
  - `parseOutput` (exact header, values verbatim)
  - `main` (prints the five `label: value` lines)
  - Exit codes 2 and 1 as in the design.

  Files: `scripts/report.js`
- [x] 3. Check k6's `constant-arrival-rate` docs for the installed k6 v2.4.0, then write `load.k6.js`:
  - `RATE` and `DURATION` from `-e`, both validated
  - the `bench-key` key
  - 8 fixed texts
  - `preAllocatedVUs` 20 and `maxVUs` 100
  - the check `status is 202` and the threshold `checks: ['rate==1.0']`

  Files: `scripts/load.k6.js`
- [x] 4. Rename `bench/results.csv` to `bench/results-attempt1.csv`, keeping the first attempt's rows as a record. Then create a new `bench/results.csv` with only the header row. Files: `bench/results-attempt1.csv`, `bench/results.csv`
- [x] 5. Run A: 1 worker, `MAX_BATCH_SIZE=1`, `RATE=60`, `DURATION=60s`. Use the per-run steps 1 to 8 and append row A. Its `notes` say the first attempt at RATE=12 is kept in `results-attempt1.csv`. Files: `bench/results.csv`
- [x] 6. Run B: 2 workers, `MAX_BATCH_SIZE=1`, `RATE=60`, `DURATION=60s`. Use the per-run steps 1 to 8 and append row B. Files: `bench/results.csv`
- [x] 7. Run C: 4 workers, `MAX_BATCH_SIZE=1`, `RATE=60`, `DURATION=60s`. Use the per-run steps 1 to 8 and append row C. Files: `bench/results.csv`
- [x] 8. Run D: 1 worker, `MAX_BATCH_SIZE=16`, `RATE=60`, `DURATION=60s`. Use the per-run steps 1 to 8 and append row D. Files: `bench/results.csv`
- [x] 9. Run E: 2 workers, `MAX_BATCH_SIZE=16`, `RATE=60`, `DURATION=60s`. Use the per-run steps 1 to 8 and append row E. Files: `bench/results.csv`
- [x] 10. Run F: 4 workers, `MAX_BATCH_SIZE=16`, `RATE=60`, `DURATION=60s`. Use the per-run steps 1 to 8 and append row F. Files: `bench/results.csv`
- [x] 11. Run G: 2 workers, `MAX_BATCH_SIZE=16`, `RATE=5`, `DURATION=60s`. Use the per-run steps 1 to 8 and append row G. Files: `bench/results.csv`

## Per-run steps (tasks 5 to 11)

1. Run `MAX_BATCH_SIZE=<b> docker compose up -d --force-recreate --no-deps --scale worker=<N> worker`.
2. Wait until `docker compose logs worker | grep -c 'worker ready'` reaches N.
3. Warm up with `k6 run -e RATE=5 -e DURATION=10s scripts/load.k6.js`.
4. Wait until `inference.jobs` shows 0 messages, then take the start time with `SELECT to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.
5. Run k6 with the run's RATE and DURATION. Keep the summary: checks failed and dropped iterations.
6. Drain: poll every 5 s until both are true:
   - `inference.jobs` shows 0 messages.
   - No job created since the start time is still queued or processing.

   Give up after 15 min and record that in `notes`.
7. Run `node scripts/report.js <start>`.
8. Append one CSV row:
   - Machine details from `PROGRESS.md`.
   - The k6 settings.
   - The `report.js` values, verbatim.
   - Any failure, in `notes`.
   - If k6's summary has no `dropped_iterations` line, write 0 in `k6_dropped_iterations` and say in `notes` that the line was absent.

Never invent, round or smooth a number.
