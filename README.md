# Inference Engine

An async sentiment-inference service that keeps every job through worker crashes: Express takes the job, PostgreSQL records it, RabbitMQ carries it, and Python workers run DistilBERT on CPU.

## Live

https://52-66-244-193.sslip.io

- `GET /health` is public.
- `/jobs` needs an API key in the `X-API-Key` header. No key is published here.

## Architecture

```mermaid
flowchart LR
  client["Client (curl, k6)"]
  gha["GitHub Actions"]
  ghcr["GHCR"]
  report["scripts/report.js"]

  subgraph vm["VM (deploy/docker-compose.prod.yml)"]
    caddy["Caddy (HTTPS)"]
    subgraph apibox["Express API"]
      api["POST /jobs, GET /jobs/:id, GET /health"]
      sweeper["Sweeper (every 30 s)"]
    end
    redis[("Redis")]
    pg[("PostgreSQL")]
    mq["RabbitMQ inference.jobs"]
    dlq["inference.jobs.dlq"]
    worker["Worker x1 (DistilBERT, CPU)"]
  end

  client -- "1 HTTPS" --> caddy
  caddy -- "2 reverse_proxy api:3000" --> api
  api -- "3 INCR + EXPIRE (rate limit)" --> redis
  api -. "4 queue depth check" .-> mq
  api -- "5 INSERT job" --> pg
  api -- "6 publish (confirm), then set publishedAt" --> mq
  mq -- "7 deliver (prefetch = MAX_BATCH_SIZE)" --> worker
  worker -- "8 claim, write result, commit" --> pg
  worker -. "8b ack after commit" .-> mq
  mq -- "9 via jobs.dlx after MAX_ATTEMPTS or for a malformed message" --> dlq
  client -- "10 poll GET /jobs/:id" --> caddy
  sweeper -- "11 read unpublished jobs" --> pg
  sweeper -- "12 republish" --> mq
  gha -- "13 push ie-api, ie-worker" --> ghcr
  gha -- "14 deploy over SSH" --> vm
  vm -. "pull images" .-> ghcr
  report -. "SQL via psql" .-> pg
```

- Caddy runs only on the VM. Locally, clients call the API on port 3000. All k6 runs were local.
- Arrow 4 runs before the insert. Over `MAX_QUEUE_DEPTH` the API answers 503 and writes nothing.
- Arrow 9: the worker retries a failed job by republishing it with `x-attempt + 1`. At `MAX_ATTEMPTS` (3 in `.env.example`) it marks the job failed and nacks it with `requeue=False`. The `jobs.dlx` exchange routes it to `inference.jobs.dlq`. A malformed message is also nacked with requeue=False and goes to the same queue.
- The Sweeper runs inside the API process (`api/src/jobs/sweeper.js`).
- Arrow 14 runs only after CI passes on a push to main. The VM then runs `up -d --scale worker=1`, so the live VM runs one worker. A health gate checks `/health` up to 30 times, 10 s apart.
- Worker settings in `.env.example`: `TORCH_THREADS=1`, `MAX_BATCH_SIZE=16`, `MAX_BATCH_WAIT_MS=50`.

## How failure recovery works

- **A worker dies before it acks.** RabbitMQ redelivers the message.
- **Inference fails.** The worker republishes the job with the next attempt number. At the limit, the job is marked failed and goes to the dead letter queue.
- **The publish after the insert fails.** The job stays `queued` with no `publishedAt`. The Sweeper republishes it once it is older than 30 s, on its next 30 s run (30 to about 60 s).
- **A job is delivered twice.** The guarded SQL writes the result only once.

The chaos test (`scripts/chaos.js`) submits 1,000 jobs to the local stack with 3 workers. It SIGKILLs a random worker every 5 s. The saved result of the acceptance run (`specs/f8-3/review.md`, line 29):

- done 1000/1000
- failed 0
- written twice 0
- written zero 0
- SUM(attempts) 1022
- exit=0

1022 attempts for 1000 jobs means 22 extra attempts. The cause was not measured.

## Benchmarks

| Run | Workers | Max batch | Rate (/s) | Duration | Jobs | Jobs/s | p50 ms | p95 ms | p99 ms | k6 dropped |
|-----|---------|-----------|-----------|----------|------|--------|--------|--------|--------|------------|
| A | 1 | 1 | 60 | 60s | 3601 | 15.0 | 86623 | 170597 | 178257 | 0 |
| B | 2 | 1 | 60 | 60s | 3588 | 14.4 | 88120 | 179493 | 185469 | 13 |
| C | 4 | 1 | 60 | 60s | 3584 | 14.1 | 98830 | 183965 | 193003 | 17 |
| D | 1 | 16 | 60 | 60s | 3600 | 45.0 | 11468 | 19124 | 19756 | 0 |
| E | 2 | 16 | 60 | 60s | 3601 | 53.5 | 4273 | 7660 | 7996 | 0 |
| F | 4 | 16 | 60 | 60s | 3590 | 48.7 | 5000 | 13528 | 14444 | 10 |
| G | 2 | 16 | 5 | 60s | 301 | 5.0 | 404 | 1272 | 1695 | 0 |

Jobs/s is rounded to one decimal and latencies to whole milliseconds; the exact values are in `bench/results.csv`. Where k6 printed no `dropped_iterations` line, the CSV records 0 (see its notes column).

![Benchmark chart](bench/chart.png)

The runs used one Apple M2 laptop, with the load generator on the same machine. The first attempt at RATE=12 is kept in `bench/results-attempt1.csv`.

Limits:

- Worker count was not verified for runs A, B, C, E and F (see the notes column).
- Why more workers did not help without batching is unknown.
- Latency in the overloaded runs A to F is mostly queue wait.
- Small differences are within run-to-run noise.
- `report.js` counts every client's jobs after the start time.

## Design decisions and trade-offs

### Write to the DB before publishing

What: the API inserts the job row first, then publishes the message.
Why: a message never points to a job that does not exist.
Cost: a second write sets `publishedAt`. If the publish fails, the job waits for the Sweeper (30 s age, 30 s interval).
File: `api/src/routes/jobs.js`, with `api/src/jobs/sweeper.js`.

### One message per job

What: each job is one persistent message, confirmed by the broker.
Why: a job is retried, acked or dead-lettered on its own.
Cost: one broker message and one confirm per job. The worker has to rebuild batches (`collect_batch`).
File: `api/src/queue/publisher.js`.

### Ack after the DB commit

What: the worker acks a message only after the result is committed.
Why: once acked, the broker forgets the message. Acking earlier could lose a job on a crash.
Cost: a crash between commit and ack redelivers the job, and work repeats. The chaos run used 1022 attempts for 1000 jobs.
File: `worker/worker.py` (`handle_message`, `process_batch`).

### Idempotent result write

What: the claim and the result write are guarded SQL updates. The claim needs `status IN ('queued', 'processing')`; the result write needs `status <> 'done'`.
Why: a redelivered job cannot be written twice.
Cost: the model may run twice for one job. The chaos run wrote no result twice.
File: `worker/db.py`.

### Stateless workers

What: workers keep no job state. All state lives in PostgreSQL and RabbitMQ.
Why: any worker can die or be added with `--scale worker=N`.
Cost: each worker loads its own model copy (900m memory cap per worker in prod). `worker/db.py` opens a new connection per call.
File: `worker/worker.py`, scaled by `docker-compose.yml`.

### One PyTorch thread per worker

What: each worker calls `torch.set_num_threads(TORCH_THREADS)` with `TORCH_THREADS=1` before loading the model.
Why: so that several workers on one machine do not oversubscribe the cores. No benchmark here isolates this effect.
Cost: one worker uses one core for inference.
File: `worker/worker.py` (`set_torch_threads`).

**Accepted trade-off:** when predict or the database write fails for a whole batch, every job in that batch loses one attempt. One bad batch can move good jobs closer to the dead letter queue. See the `except` branch in `process_batch` in `worker/worker.py`.

## What I'd do next

- Record the consumer count on `inference.jobs` in each benchmark run.
- Run the load generator on a different machine.
- Isolate a failing job inside a batch, so the other jobs keep their attempts.
- Pool database connections in the worker.

## API examples

Read the key into a variable; it is never printed:

```sh
read -rs KEY
API=https://52-66-244-193.sslip.io
```

Submit a job (202):

```sh
curl -s -H 'Content-Type: application/json' -H "X-API-Key: $KEY" \
  -d '{"text":"Delivery was fast and the product works great"}' "$API/jobs"
# {"jobId":"<uuid>","status":"queued"}
```

Poll it (200, or 404 for an unknown id or another key's job):

```sh
curl -s -H "X-API-Key: $KEY" "$API/jobs/<jobId>"
# {"jobId":"<uuid>","status":"done","result":{"label":"POSITIVE","score":<score>},"attempts":1,"createdAt":"...","completedAt":"..."}
```

Errors: 400 for bad input, 401 for a missing or unknown key, 429 over the rate limit, 503 when the queue is full.

## Quickstart

```sh
cp .env.example .env
docker compose up -d --build --scale worker=3
read -rs KEY
H="X-API-Key: $KEY" scripts/smoke.sh
```

- `read -rs KEY` takes one of the keys in `API_KEYS` in `.env` and does not echo it.
- `scripts/smoke.sh` submits 20 jobs and prints `20/20 done` when every job finishes.
- On a cold start, wait until `docker compose logs worker` shows `worker ready` before running scripts/smoke.sh; the model takes time to load.
- Migrations run when the API starts (`api/Dockerfile`).
- The `.env.example` values, including the passwords, are for local use only and must be replaced on any server.

## Rollback

To redeploy a previous commit, run this on the VM, replacing `<previous-sha>` with that commit's full SHA:

```sh
cd ~/app && export TAG=<previous-sha> && docker compose --env-file .env -f docker-compose.prod.yml pull && docker compose --env-file .env -f docker-compose.prod.yml up -d --scale worker=1
```

Re-running that commit's Deploy run from the Actions tab does the same.
