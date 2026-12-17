# f8-1 Design: the sweeper

## Context

`POST /jobs` writes the row first, then publishes (`api/src/routes/jobs.js` `publishJob`). If the publish or the `published_at` update fails, the row stays `queued` with `published_at IS NULL` and no worker ever sees it. The sweeper finds those rows and republishes them.

Constraints: it selects only unpublished `queued` jobs older than 30 s, never every queued job. It sets `published_at` only after the broker confirms. Containers, docker compose, sleep, `q` and curl are run only by /validate. /tasks and /build do not start the server and do not write or run tests.

## Modules

- `api/src/jobs/sweeper.js` (new). Owns the timer, the overlap guard and one sweep run.
- `api/src/server.js` (edit). Starts the sweeper after `publisher.init()` succeeds, and stops it on SIGTERM/SIGINT.
- Reused as is:
  - `publish({ jobId, text })` from `api/src/queue/publisher.js`. It uses the confirm channel, the message body `{ jobId, text }` and the header `x-attempt: 1`, and resolves only on the broker ack.
  - `logger` from `api/src/config.js`.
  - The Prisma client from `api/src/db.js`, loaded lazily inside the run, as `routes/jobs.js` does.
  - The existing `@@index([status, createdAt])` serves the query. No schema change.

## Constants (in sweeper.js)

- `INTERVAL_MS = 30_000`
- `MIN_AGE_MS = 30_000`
- `BATCH_SIZE = 100`, the bound per run

## Functions (sweeper.js)

- `sweepOnce()` → `Promise<number>`. Runs one sweep and returns how many jobs it republished. It never rejects.
  1. `prisma.job.findMany({ where: { status: 'queued', publishedAt: null, createdAt: { lt: new Date(Date.now() - MIN_AGE_MS) } }, orderBy: { createdAt: 'asc' }, take: BATCH_SIZE, select: { id: true, text: true } })`.
  2. For each job, one at a time:
     - `await publish({ jobId, text })`. This waits for the broker confirm.
     - Only after that: `prisma.job.updateMany({ where: { id, publishedAt: null }, data: { publishedAt: new Date() } })`. The `publishedAt: null` guard keeps an existing timestamp.
     - Count the job.
  3. Log `logger.info({ republished: n }, 'sweeper run complete')` on every run, including when `n` is 0.
- `start()`. Idempotent. It sets `timer = setInterval(tick, INTERVAL_MS)`, then calls `timer.unref()` so the 30 s timer never keeps a process alive by itself. The HTTP server keeps the API running, and this lets Jest exit.
- `tick()`. If `running` is set, it returns, so two runs never overlap. Otherwise it sets `running = sweepOnce().finally(() => { running = null })`.
- `stop()` → `Promise<void>`. It runs `clearInterval(timer)`, sets `timer = null`, then awaits `running` if one is in flight. Idempotent.
- Exports: `{ start, stop, sweepOnce }`. `sweepOnce` is exported for /validate's tests.

## server.js changes

- After `await publisher.init()` succeeds, call `sweeper.start()`.
- Add `shutdown(signal)` on `process.once('SIGTERM')` and `process.once('SIGINT')`. It runs `await sweeper.stop()`, logs `shutting down`, then `process.exit(0)`. This keeps the current exit behaviour. Draining HTTP and closing the publisher and Prisma are left to f8-2.

## Order of operations

1. `publisher.init()`, then `sweeper.start()`, then `app.listen()`.
2. Every 30 s: `tick`. Skip if a run is in flight, otherwise select, publish (confirm), set `published_at`, count, and log the count.
3. On a signal: `stop()` clears the timer and waits for the in-flight run, then the process exits.

## Error handling

The rule is to log `name` and `code` only, never `err.message`, the stack or the URL, as elsewhere.

- **findMany fails.** Log `{ stage: 'select' }` and return 0. The next tick retries. This path returns 0 before the `sweeper run complete` log, because the select failure is already logged.
- **publish fails.** Log `{ jobId, stage: 'publish' }` and stop this run, because the channel is probably down. `published_at` stays NULL, so the next run retries the job.
- **update fails after the confirm.** Log `{ jobId, stage: 'update' }` and continue. The job may be published again on a later run. The worker's idempotent claim (f6-1) makes that duplicate harmless.
- `sweepOnce` catches everything. `tick` never produces an unhandled rejection.
- A job the worker has already claimed (status no longer `queued`) is not selected again.

## Acceptance criteria

1. **The inserted `sweep` row, with `created_at = now() - 1 min`, gets `pub = t` within 35 s.** The row is queued, unpublished and older than 30 s, so the next tick (≤ 30 s) selects it. The broker confirms the publish even with the workers stopped, because the queue is durable. `published_at` is then set.
2. **After `docker compose up -d --scale worker=3`, the job reaches `done`.** The message is in `inference.jobs` with the normal body and `x-attempt: 1`, so a worker consumes it as usual.
3. **The constraints hold.** The `where` clause selects only unpublished queued jobs older than 30 s. `take` bounds each run. The `published_at` update comes after the awaited confirm. The `running` guard prevents overlap. The count is logged on each run.

## Verification (by /validate only)

Run the spec's acceptance steps. Check the API logs for `sweeper run complete` with `republished: 1`. The test-writer covers `sweepOnce` with a mocked prisma and publisher: the where clause, the bound, update only after publish resolves, a publish failure leaving the row unchanged, and no overlap.
