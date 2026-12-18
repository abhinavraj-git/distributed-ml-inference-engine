# f10-2 report.js, k6 load script, benchmark matrix

## Goal

Write `scripts/report.js` and `scripts/load.k6.js`, then run benchmark runs A to G together with the user. Record each run's real numbers from `report.js` in `bench/results.csv`.

## Scope

### report.js

- Runs the SQL below, plus one p95 line, through `docker compose exec postgres psql`.
- Its first argument is the run's start time (ISO 8601), bound to `$1`.
- Prints `jobs`, `jobs_per_sec`, `p50_ms`, `p95_ms` and `p99_ms` exactly as returned.
- Checks that the first argument is a valid ISO 8601 time and exits with an error otherwise; it never puts unchecked text into the SQL.

```sql
WITH t AS (SELECT created_at, completed_at, EXTRACT(EPOCH FROM completed_at - created_at) * 1000 AS ms FROM jobs WHERE status = 'done' AND created_at >= $1) SELECT count(*) AS jobs, count(*) / EXTRACT(EPOCH FROM max(completed_at) - min(created_at)) AS jobs_per_sec, percentile_cont(0.50) WITHIN GROUP (ORDER BY ms) AS p50_ms, percentile_cont(0.99) WITHIN GROUP (ORDER BY ms) AS p99_ms FROM t;
```

### load.k6.js

- Uses the `constant-arrival-rate` executor. Check k6's docs for its options; k6 is installed from Homebrew.
- Takes `RATE` and `DURATION` from `-e` variables.
- Uses the API key `bench-key`.
- Uses a fixed text set.
- Checks that each response's status is 202.

### docker-compose.yml

- Edit the worker environment only.
- Pass `MAX_BATCH_SIZE` through from the shell, the same way `RATE_LIMIT_PER_MIN` reaches the api: a shell value with the `:?` form. Do not edit `.env`.

### Benchmark runs

All runs use the same machine and the same text set.

| Run | Workers | Batching (MAX_BATCH_SIZE / wait) | Load |
|-----|---------|----------------------------------|------|
| A | 1 | off (size 1) | same near-saturation load |
| B | 2 | off (size 1) | same near-saturation load |
| C | 4 | off (size 1) | same near-saturation load |
| D | 1 | 16 / 50 ms | same near-saturation load |
| E | 2 | 16 / 50 ms | same near-saturation load |
| F | 4 | 16 / 50 ms | same near-saturation load |
| G | 2 | 16 / 50 ms | low load (e.g. 5/s) |

- Machine: this Mac, against the local compose stack at `http://localhost:3000`. The machine details are in `PROGRESS.md`.
- Raise `RATE_LIMIT_PER_MIN` once on the api.
- Each run:
  1. Set the worker count and `MAX_BATCH_SIZE`.
  2. Recreate the workers with `docker compose up -d --force-recreate --no-deps --scale worker=<N> worker`.
  3. Warm up.
  4. Run k6.
  5. Run `report.js`.
  6. Append one CSV row with the machine details and the k6 settings.
- Choose the rate and duration so the queue stays below `MAX_QUEUE_DEPTH`. The api must never answer 429 or 503.
- Record the k6 check failures for each run.
- Take the run's start time (UTC, ISO 8601) after the warm-up and just before k6 starts, so warm-up jobs are not counted.
- Before running report.js, wait until inference.jobs has 0 messages and no job created since the start time is still queued or processing.
- Runs A to F use the same load: RATE=60 and DURATION=60s (3600 jobs). The total stays under 4000, so the queue stays below MAX_QUEUE_DEPTH.
- Take numbers only from `report.js`. Never invent, round or smooth them. Record failed runs.

## Out of scope

- Any file not listed under Files.
- These files are still expected:
  - `scripts/verify/f10-2.sh`, added by `/validate`'s test-writer
  - `PROGRESS.md`
  - `specs/f10-2/`

## Files

- `scripts/report.js` (create)
- `scripts/load.k6.js` (create)
- `bench/results.csv` (create)
- `bench/results-attempt1.csv` (the first attempt's rows, kept as a record)
- `docker-compose.yml` (edit: worker environment only, pass `MAX_BATCH_SIZE` through from the shell)
- `bench/chart.png` (the user adds it)

## Acceptance criteria

1. `node scripts/report.js 2020-01-01T00:00:00Z` prints five labelled values: `jobs`, `jobs_per_sec`, `p50_ms`, `p95_ms` and `p99_ms`.
2. `k6 run -e RATE=5 -e DURATION=10s scripts/load.k6.js` passes the 202 check.
3. `cat bench/results.csv` shows rows A to G with real throughput, p50 and p99.
