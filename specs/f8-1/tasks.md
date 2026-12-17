# f8-1 Tasks

Do not run containers, docker compose, sleep, `q` or curl. Do not start the server. Do not write or run tests.

- [x] 1. Create `api/src/jobs/sweeper.js` with these parts:
  - Requires: `logger` from `../config` and `publish` from `../queue/publisher`.
  - Constants: `INTERVAL_MS = 30_000`, `MIN_AGE_MS = 30_000`, `BATCH_SIZE = 100`.
  - Module state: `timer = null`, `running = null`.
  - Files: `api/src/jobs/sweeper.js`
- [x] 2. Implement `sweepOnce()`. It loads prisma lazily with `require('../db')`. It runs `findMany` with `status: 'queued'`, `publishedAt: null` and `createdAt < now - MIN_AGE_MS`, ordered by `createdAt` asc, with `take: BATCH_SIZE`, selecting only `id` and `text`.
  - If the select fails: log `{ stage: 'select', name, code }` and return 0.
  - Files: `api/src/jobs/sweeper.js`
- [x] 3. In `sweepOnce()`, loop over the jobs one at a time:
  - `await publish({ jobId, text })`. If it fails, log `{ jobId, stage: 'publish', name, code }` and break.
  - Then `updateMany({ where: { id, publishedAt: null }, data: { publishedAt: new Date() } })`. If it fails, log `{ jobId, stage: 'update', name, code }` and continue.
  - Count each job whose update succeeds.
  - Files: `api/src/jobs/sweeper.js`
- [x] 4. At the end of `sweepOnce()`, log `logger.info({ republished: n }, 'sweeper run complete')` and return `n`. Make sure it never rejects, with an outer try/catch.
  - Files: `api/src/jobs/sweeper.js`
- [x] 5. Implement the timer and exports:
  - `tick()`: skip if `running` is set; otherwise set `running = sweepOnce().finally(() => { running = null })`.
  - `start()`: idempotent `setInterval(tick, INTERVAL_MS)`.
  - `stop()`: `clearInterval`, set `timer = null`, then await `running`.
  - Export `{ start, stop, sweepOnce }`.
  - Files: `api/src/jobs/sweeper.js`
- [x] 6. In `api/src/server.js`:
  - Require `./jobs/sweeper` and call `sweeper.start()` after `publisher.init()` succeeds, before `app.listen`.
  - Add `shutdown(signal)` on `process.once('SIGTERM')` and `process.once('SIGINT')`. It awaits `sweeper.stop()`, logs `{ signal }` with 'shutting down', then calls `process.exit(0)`.
  - Files: `api/src/server.js`
