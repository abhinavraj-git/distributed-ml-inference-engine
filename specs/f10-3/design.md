# f10-3 Design: README, design decisions

Every arrow, the attempt limit and the worker settings below were checked against the code and the compose files. Mismatches and findings are marked **Note**.

## Modules (files)

| File | Change |
|---|---|
| `README.md` | Edit: rewrite everything above `## Rollback`; keep Rollback last, unchanged |
Read-only sources:

- `bench/results.csv`, `bench/results-attempt1.csv`, `bench/chart.png`
- `specs/f8-3/review.md` (saved chaos output, line 29)
- `docker-compose.yml`, `deploy/docker-compose.prod.yml`, `deploy/Caddyfile`, `.env.example`
- `.github/workflows/deploy.yml`
- `scripts/*`, `api/src/**`, `api/Dockerfile`, `worker/*.py`

## Functions (README sections, in order)

1. **`# Inference Engine` + one-line pitch.**
2. **`## Live`**: https://52-66-244-193.sslip.io.
   - `/health` is public (`api/src/app.js` mounts it before `requireApiKey`).
   - `/jobs` needs `X-API-Key`.
   - No key appears.
3. **`## Architecture`**: an image at docs/architecture.png with these numbered arrows:
   1. Client (curl, k6) → Caddy. **Note:** Caddy runs only on the VM. Locally the client calls the API on :3000, and all k6 runs were local.
   2. Caddy → Express API (`reverse_proxy api:3000`, `deploy/Caddyfile`).
   3. API → Redis: `INCR` + `EXPIRE 60` in one MULTI on key `rl:<key>:<minute>` (`api/src/middleware/rateLimit.js`).
   4. API ⇢ RabbitMQ (dashed): `checkQueue` depth, cached 1 s; over `MAX_QUEUE_DEPTH` returns 503. This runs before the insert (`api/src/routes/jobs.js`, `api/src/queue/publisher.js`).
   5. API → PostgreSQL: insert the job.
   6. API → RabbitMQ `inference.jobs`: persistent message on a confirm channel. **Note:** a `publishedAt` update follows; that second DB write is mentioned in the edge label.
   7. RabbitMQ → workers (prefetch = `MAX_BATCH_SIZE`).
   8. Worker → PostgreSQL: claim (`attempts + 1`), predict, write the result, commit, then ack.
   9. RabbitMQ → `inference.jobs.dlq` via the `jobs.dlx` fanout exchange. **Note:** the worker triggers this:
      - Below the limit, it republishes with `x-attempt + 1`, then acks.
      - At `x-attempt = MAX_ATTEMPTS`, it marks the job failed, then nacks with `requeue=False`.
      - Malformed messages also go there.
      - The limit is `MAX_ATTEMPTS`: 3 in `.env.example` and the worker default (`worker/worker.py:30`). The VM's `.env` is not in the repo, so the README says "3 in `.env.example`".
   10. Client → GET `/jobs/:id` (poll), which reads PostgreSQL.
   11. Sweeper reads PostgreSQL for jobs that are `queued`, have a null `publishedAt` and are older than 30 s (every 30 s, 100 at most).
   12. Sweeper → RabbitMQ republish. **Note:** the Sweeper runs inside the API process (`api/src/jobs/sweeper.js`, started by `api/src/server.js`), so the diagram draws it inside the API box.
   13. GitHub Actions → GHCR: `ie-api` and `ie-worker`, tagged with the SHA and `latest`. Runs only after CI succeeds on a push to main.
   14. GitHub Actions → VM over SSH; the VM pulls from GHCR. Then a health gate: 30 tries, 10 s apart, on `/health`.
   - Unnumbered dotted arrow: `report.js` → PostgreSQL (SQL via `docker compose exec postgres psql`).
   - **Workers as they run:**
     - The VM runs 1 worker. `deploy.yml` uses `--scale worker=1`, which overrides `replicas: 2` in `deploy/docker-compose.prod.yml`.
     - Locally, the count is set with `--scale worker=N`: 3 in the chaos run, 1/2/4 in the benchmarks.
     - Worker settings: `TORCH_THREADS=1`, `MAX_BATCH_SIZE=16`, `MAX_BATCH_WAIT_MS=50` (`.env.example`).
4. **`## How failure recovery works`**: these short paths:
   - A worker crash before ack leads to redelivery.
   - A failure leads to retry, and to the DLQ at the limit.
   - A lost publish is caught by the Sweeper.
   - A redelivery is harmless because the SQL is guarded.

   Numbers come only from `specs/f8-3/review.md:29`:
   - done 1000/1000, failed 0
   - written twice 0, written zero 0
   - `SUM(attempts)` 1022, exit=0

   The setup comes from `scripts/chaos.js`: 3 workers, a random worker SIGKILLed every 5 s, local stack.
5. **`## Benchmarks`**:
   - Table rows A–G with: workers, max_batch_size, rate, duration, jobs, jobs_per_sec, p50/p95/p99 ms, dropped iterations.
   - Values come from `bench/results.csv`, rounded for display: jobs_per_sec to one decimal; p50, p95 and p99 to whole milliseconds. Other columns are copied as they are.
   - One sentence under the table says the values are rounded and the exact values are in `bench/results.csv`.
   - Then `![Benchmark chart](bench/chart.png)`.
   - Sentences:
     - The runs used one Apple M2 laptop, with the load generator on the same machine.
     - The first attempt at RATE=12 is kept in `bench/results-attempt1.csv`.
   - A "Limits" list:
     - Worker count was not verified for runs A, B, C, E and F (see the notes column).
     - Why more workers did not help without batching is unknown.
     - Latency in the overloaded runs A to F is mostly queue wait.
     - Small differences are within run-to-run noise.
     - `report.js` counts every client's jobs after the start time.
6. **`## Design decisions and trade-offs`**: six `###` headings, each with what, why, cost and file:
   1. *Write to the DB before publishing*: `api/src/routes/jobs.js`. Cost: a second write (`publishedAt`); a lost publish waits up to about 60 s for the Sweeper (`api/src/jobs/sweeper.js`).
   2. *One message per job*: `api/src/queue/publisher.js`. Cost: one broker message plus a confirm per job; the worker has to rebuild batches (`collect_batch` in `worker/worker.py`).
   3. *Ack after the DB commit*: `worker/worker.py` (`handle_message`, `process_batch`). Cost: a crash between commit and ack means a redelivery and repeated work. Evidence: `SUM(attempts)` 1022 for 1000 jobs.
   4. *Idempotent result write*: `worker/db.py` (`WHERE status <> 'done'`, guarded claim). Cost: the model may run twice for one job. Evidence: written twice 0.
   5. *Stateless workers*: `worker/worker.py`; scaling via `--scale` in `docker-compose.yml`. Cost:
      - each worker loads its own model copy (900m cap per worker in prod)
      - `worker/db.py` opens one connection per call
   6. *One PyTorch thread per worker*: `worker/worker.py` (`set_torch_threads`), `TORCH_THREADS=1`. Cost: one worker uses one core for inference.
   - At the end of the section, a bold paragraph (not a `###` heading), so `README.md` has exactly six `###` headings: **Accepted trade-off:** when predict or the database write fails for a whole batch, every job in that batch loses one attempt (`worker/worker.py`, the `process_batch` except branch).
7. **`## What I'd do next`**: short items, each tied to a stated limit:
   - verify the consumer count in benchmarks
   - run the load generator on another machine
   - add per-job failure isolation in batches
   - pool DB connections
8. **`## API examples`**:
   - `POST /jobs` and `GET /jobs/:id` with `-H "X-API-Key: $KEY"`, shaped like the `post` and `jid` helpers in `CLAUDE.md`.
   - Response fields come from `api/src/routes/jobs.js`.
9. **`## Quickstart`**:
   - `cp .env.example .env`
   - `docker compose up -d --build --scale worker=3` (as in `scripts/verify/f8-3.sh`)
   - `read -rs KEY`, then `H="X-API-Key: $KEY" scripts/smoke.sh`
   - Migrations run on API start (`api/Dockerfile` CMD).
   - The `.env.example` values, including the passwords, are for local use only and must be replaced on any server.
10. **`## Rollback`**: unchanged.

## Order of operations (for /tasks)

1. Read the sources above.
2. README sections 1–9, in order, above an unchanged Rollback.

No task starts the server, starts or stops containers, runs curl, or writes or runs tests. The only /build work is reading files and editing `README.md`.

## Error handling

- A number not found in `bench/results.csv` or `specs/f8-3/review.md:29` is left out.
- A decision whose file doesn't exist is not written.
- A command not found in existing scripts, compose files, `deploy.yml`, `CLAUDE.md` or `.env.example` is not used.
- Any key is shown only as `$KEY`.

## How each acceptance criterion is met

1. `grep -n '^## ' README.md` lists Live, Architecture, How failure recovery works, Benchmarks, Design decisions and trade-offs, What I'd do next, API examples, Quickstart, Rollback, in that order.
2. `grep -n -A2 '^### ' README.md` shows exactly six decisions, each followed by a "What:" line.
## Verification

**Run by /validate only.** /tasks and /build must not start the server, stop or start containers, run curl, or write or run tests.

- The two `grep` commands above.
- `grep -c 'demo-key-1\|bench-key' README.md` expected to be 0.
- Every number in `README.md` checked against `bench/results.csv` and `specs/f8-3/review.md`; the rounded benchmark values are compared with the CSV values rounded the same way.
- `ls` on every file named in Design decisions.
