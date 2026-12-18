# f10-2 Review

Scope: working tree vs `main` (docker-compose.yml, scripts/report.js, scripts/load.k6.js, bench/results.csv, bench/results-attempt1.csv, scripts/verify/f10-2.sh, PROGRESS.md), checked against specs/f10-2/design.md, spec.md, CLAUDE.md and SCOPE.md.

CLAUDE.md hard rules: no violations. Nothing touches the Prisma schema, the publish path, ack ordering or requeue. report.js only reads. The compose edit matches the design exactly: worker `<<: *app-env` plus `MAX_BATCH_SIZE: ${MAX_BATCH_SIZE:?...}`, the same form the api uses for RATE_LIMIT_PER_MIN, with no `.env` edit. Both scripts pass Prettier with api/.prettierrc.json.

## MUST-FIX

- bench/results.csv:2-4,6-7: The worker-count results run the wrong way, and nothing shows the runs were set up correctly. At size 1, 1/2/4 workers give 15.01 / 14.44 / 14.07 jobs/s. At size 16, 4 workers (F, 48.69) are slower than 2 (E, 53.52). Per-run step 2 only counts `worker ready` log lines. It never confirms that N consumers were attached to `inference.jobs`, for example with `rabbitmqctl list_queues name messages consumers`. f10-3 will draw its scaling conclusions from these rows. Do not change any numbers. Add the consumer-count evidence, or an explanation of the bottleneck (shared CPU with api/postgres/k6, per-message DB commit), to `notes`. If a run did not have N consumers, mark it as failed in `notes`, as the design's error-handling section requires.

## SHOULD

- bench/results.csv:2-4: spec.md calls for a "same near-saturation load", but runs A to C at RATE=60 are about 4x one worker's capacity (~15 jobs/s). p50 is 86 to 99 s and p99 is 178 to 193 s, which is almost all queue wait from a backlog of about 2700 jobs. design.md picked RATE=60 on purpose, but the spec's wording and the data don't match. Either note in run A's `notes`, or in f10-3, that the latency for A to C is backlog drain and not service time, or bring spec.md in line with the design.
- bench/results.csv:3,4,7 and scripts/load.k6.js:35-49: runs B, C and F dropped 13, 17 and 10 iterations. So the "same load" was not actually delivered the same way in every run. Dropped iterations at 60/s with maxVUs 100 mean POST /jobs sometimes took more than ~1.6 s, so the api was competing with the workers for CPU. Neither row says so in `notes`. Either record this in `notes`, or add a `dropped_iterations: ['count==0']` threshold so that k6 exits non-zero and the design's failure-recording path applies.
- scripts/verify/f10-2.sh:26-31,157: the `cleanup` trap deletes bench-key rows even when the drain loop gave up (line 157) or the script was interrupted. That can delete `queued`/`processing` rows whose messages are still in RabbitMQ, and the workers then get messages for jobs that no longer exist. Delete only after `drained=1`, or limit the DELETE to terminal statuses.
- PROGRESS.md:30: f10-2 is marked `[x]`, but `bench/chart.png`, which is listed under spec.md Files, is not in the tree yet, and /validate has not been recorded. Leave the box unchecked until the chart is added and validation passes.

## NIT

- scripts/report.js:12-14: the SQL template breaks lines unevenly. The whole first CTE plus `jobs_per_sec`/`p50_ms` sits on one very long line, then p95 and p99 each get their own line. Split it one clause per line so it is easier to compare against spec.md.
- scripts/report.js:29-43: `execFileSync` has no `timeout`, so a docker exec that hangs (for example a paused postgres container) blocks report.js forever. Add a timeout and let the existing `report failed:` path handle it.
- scripts/report.js:12: the query does not filter on `api_key = 'bench-key'`, so any other client's jobs created after the start time are counted in the run. This is how the spec's SQL is written, so record it as a limitation in f10-3. Don't change the query.
- bench/results.csv:1: the raised `RATE_LIMIT_PER_MIN` value is not recorded in any column or note. The design mentions 100000/min only in its prose. Record it once, for example in run A's `notes`.
- bench/results.csv:2,5,6,8: `jobs` is 3601 in some runs and 3600 in D (k6 sent RATE*DURATION+1 in some runs and RATE*DURATION in others). The values are correct as copied. A one-line explanation would stop readers from thinking a job was lost.
- scripts/verify/f10-2.sh:13-16: the CLAUDE.md helpers `q`, `post`, `hcode` and `jid` are defined but never used. The script uses its own `qv` instead.
- scripts/verify/f10-2.sh:138: matching on `'✗ status is 202'` depends on k6 v2's summary layout. The exit-code check at line 130 already covers the threshold.
- scripts/verify/f10-2.sh:245: copies `.env`, secrets included, into the mktemp directory. The directory is private and the copy is deleted, but `docker compose config` with an override env file built from only the needed keys would avoid the copy.
- scripts/report.js, scripts/load.k6.js: CI runs `npx eslint .` only inside `api/` (.github/workflows/ci.yml:68), so `scripts/` is never linted. load.k6.js is also ESM with k6 globals (`__ENV`), which the CommonJS config would reject. Either add a scoped config or leave `scripts/` out on purpose and write that down.
