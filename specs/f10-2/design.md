# f10-2 Design: report.js, k6 load script, benchmark matrix

## Constraints
- Raise RATE_LIMIT_PER_MIN for the runs so the limiter never answers 429; change one thing at a time (only workers or MAX_BATCH_SIZE between runs).
- /build writes the scripts, keeps the first attempt's rows, and does runs A to G, one task each; only /validate runs the acceptance commands.

## Modules
- docker-compose.yml: worker `environment:` becomes `<<: *app-env` plus `MAX_BATCH_SIZE: ${MAX_BATCH_SIZE:?MAX_BATCH_SIZE must be set in .env}`; nothing else changes, no .env edit.
- scripts/report.js: CommonJS, Node built-ins only; one query via `docker compose exec postgres psql`; prints five labelled values.
- scripts/load.k6.js: one constant-arrival-rate scenario, POST /jobs with bench-key and a fixed text set, check for 202 (options checked against k6 docs for the installed k6 v2.4.0).
- bench/results.csv: header plus one row per run A to G. bench/chart.png: added by the user.

## Functions: report.js
- parseStart(arg): must match `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$` and `Date.parse` must not be NaN; else throw.
- SQL: the spec's query, plus `percentile_cont(0.95) WITHIN GROUP (ORDER BY ms) AS p95_ms` between p50 and p99; `$1` becomes `:'start'::timestamptz`.
- runQuery(start): execFileSync docker compose exec -T postgres sh -c 'psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v start="$1" -A -F "|" -P footer=off -f -' _ <start>, SQL on stdin (psql substitutes variables only in input it reads, not in -c); no shell parses the start time.
- parseOutput(stdout): header must be exactly `jobs|jobs_per_sec|p50_ms|p95_ms|p99_ms`, then one value row; values kept as psql printed them (no Number, no rounding).
- main(): parseStart, runQuery, parseOutput, print `jobs: <v>` … `p99_ms: <v>`, one per line.

## Functions: load.k6.js
- Init: RATE must be a positive integer, DURATION non-empty, else throw; API from __ENV.API (default http://localhost:3000); KEY = 'bench-key'.
- TEXTS: fixed array of 8 short review sentences.
- options: scenarios.load with executor 'constant-arrival-rate', rate RATE, timeUnit '1s', duration DURATION, preAllocatedVUs 20, maxVUs 100; thresholds `checks: ['rate==1.0']`.
- default(): text = TEXTS[exec.scenario.iterationInTest % TEXTS.length]; http.post to /jobs with JSON body and X-API-Key; check 'status is 202'.

## bench/results.csv columns
- run, workers, max_batch_size, max_batch_wait_ms, rate, duration, start_time, jobs, jobs_per_sec, p50_ms, p95_ms, p99_ms, k6_checks_failed, k6_dropped_iterations, cpu, hw_ncpu, hw_memsize, docker_ncpu, docker_memtotal, notes.
- Machine values from PROGRESS.md: Apple M2, 8, 8589934592, 8, 7239725056.
- jobs to p99_ms copied verbatim from report.js; k6 columns copied from k6's end-of-test summary; notes records any failure (non-zero exit, report error, 429/503, drain timeout), else empty.

## Order of operations
- Task 1: edit docker-compose.yml worker environment.
- Task 2: write scripts/report.js.
- Task 3: check the constant-arrival-rate docs, then write scripts/load.k6.js.
- No probe task. RATE=60 and DURATION=60s (3600 jobs) are fixed for runs A to F, chosen from two findings:
  - The first attempt used RATE=12 from a probe that saturated the machine, so runs A to F showed no differences.
  - With no k6 running, one worker at MAX_BATCH_SIZE=1 cleared a queue at about 17 jobs/s.
  - A 20 s check at RATE=60 with 4 workers at size 16 gave 58.78 jobs/s with no failed checks.
- Task 4 (before run A): rename bench/results.csv to bench/results-attempt1.csv (the first attempt's rows, kept as a record), then create a new bench/results.csv with only the header.
- Tasks 5 to 11: runs A to G, one task each, in this order; each appends one row to the new bench/results.csv. Run A's notes say the first attempt at RATE=12 is kept in results-attempt1.csv.
  - A: 1 worker, MAX_BATCH_SIZE 1, RATE=60, DURATION=60s.
  - B: 2 workers, size 1. C: 4 workers, size 1. Both at RATE=60, DURATION=60s.
  - D: 1 worker, size 16. E: 2 workers, size 16. F: 4 workers, size 16. All at RATE=60, DURATION=60s.
  - G: 2 workers, size 16, RATE=5, DURATION=60s (300 jobs).
  - MAX_BATCH_WAIT_MS stays 50 from .env; with size 1 each batch closes at its first message, so batching is off.
- Each run's steps:
  1. `MAX_BATCH_SIZE=<b> docker compose up -d --force-recreate --no-deps --scale worker=<N> worker`.
  2. Wait until `docker compose logs worker | grep -c 'worker ready'` reaches N.
  3. Warm up: `k6 run -e RATE=5 -e DURATION=10s scripts/load.k6.js`.
  4. Wait until `docker compose exec -T rabbitmq rabbitmqctl list_queues -q name messages` shows `inference.jobs 0`, then take the start time from the DB clock: `SELECT to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.
  5. Run k6 with the run's RATE and DURATION; keep its summary.
  6. Drain for the run itself: poll every 5 s until inference.jobs shows 0 messages and `SELECT count(*) FROM jobs WHERE created_at >= '<start>' AND status IN ('queued','processing')` returns 0; give up after 15 minutes and record that in notes.
  7. `node scripts/report.js <start>`.
  8. Append one CSV row.
- Each run starts from an empty queue and sends under 4000 jobs, so the queue stays under MAX_QUEUE_DEPTH (5000); the 100000/min limit stays far above any minute's requests.

## Error handling
- report.js, missing or invalid argument: usage line to stderr, exit 2; nothing reaches psql.
- report.js, docker or psql failure (Postgres down, or ON_ERROR_STOP on division by zero when max(completed_at) = min(created_at)): print `report failed: <psql stderr>`, exit 1.
- report.js, unexpected header or row count: print `unexpected psql output`, exit 1.
- report.js, zero jobs: empty or NULL values printed exactly as returned, never replaced.
- load.k6.js, bad RATE or DURATION: throw in init, so k6 sends nothing.
- load.k6.js, non-202 response: the check fails and the threshold makes k6 exit non-zero; the count goes in k6_checks_failed.
- Failed or partial run: its row is still appended with whatever report.js returned and the failure in notes; never silently re-run; no number invented, rounded or smoothed.

## How each acceptance criterion is met
1. `node scripts/report.js 2020-01-01T00:00:00Z`: parseStart accepts it, the query returns one row of five named columns, and main prints them as `label: value`.
2. `k6 run -e RATE=5 -e DURATION=10s scripts/load.k6.js`: 50 requests stay under even the default 60/min limit, and with an empty queue the api answers 202, so the checks threshold passes.
3. `cat bench/results.csv`: tasks 5 to 11 each append one row with jobs_per_sec, p50_ms and p99_ms copied verbatim from report.js for that run's start time.

## Verification
Run by /validate only. /tasks and /build must not run these acceptance commands.

```sh
node scripts/report.js 2020-01-01T00:00:00Z            # five labelled values
k6 run -e RATE=5 -e DURATION=10s scripts/load.k6.js    # status is 202: 100%
cat bench/results.csv                                  # rows A–G with real jobs_per_sec, p50_ms, p99_ms
```
