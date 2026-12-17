# f7-3 Queue-depth backpressure — tasks

- [x] 1. `api/src/config.js`: add `parsePositiveInt(raw)` (positive whole number or `null`); make `parseRateLimit` an alias of it; export both.
- [x] 2. `api/src/config.js`: in `loadConfig()`, validate `MAX_QUEUE_DEPTH` with `parsePositiveInt`; if invalid or missing, `logger.fatal('MAX_QUEUE_DEPTH must be a positive whole number')` and `process.exit(1)`; add `maxQueueDepth` to the returned config. No default.
- [x] 3. `.env.example`: confirm `MAX_QUEUE_DEPTH=5000` is present; add it only if missing (no duplicate).
- [x] 4. `api/src/queue/publisher.js`: add constants `DEPTH_TTL_MS = 1000`, `DEPTH_TIMEOUT_MS = 1000` and module state `depthChannel`, `cachedDepth`, `checkedAt`, `inflight`.
- [x] 5. `api/src/queue/publisher.js`: add `getDepthChannel()` — lazily `connection.createChannel()` (plain, separate from the confirm channel); `error`/`close` handlers log only `name`/`code` and clear `depthChannel` if it is still current; throw if there is no connection.
- [x] 6. `api/src/queue/publisher.js`: add `fetchDepth()` — race `checkQueue(JOBS_QUEUE)` against a `DEPTH_TIMEOUT_MS` timer, resolve to `messageCount`, and `clearTimeout` the timer in a `finally` after the race settles.
- [x] 7. `api/src/queue/publisher.js`: add `depth()` — return `cachedDepth` within `DEPTH_TTL_MS`; return the shared `inflight` promise if one is running; otherwise run `fetchDepth()`, cache the count on success, or cache `null` and log one `logger.warn({ name, code }, 'queue depth unavailable, allowing request')` on failure; set `checkedAt` and clear `inflight` in `finally`; never reject.
- [x] 8. `api/src/queue/publisher.js`: extend `close()` to close `depthChannel` (ignore errors) and reset `cachedDepth`, `checkedAt`, `inflight`; export `depth`.
- [x] 9. `api/src/routes/jobs.js`: import `depth` from the publisher and `parsePositiveInt` from config; add `RETRY_AFTER_SECONDS = 5` and `maxQueueDepth()`.
- [x] 10. `api/src/routes/jobs.js`: in `createJob`, after Zod validation and before `prisma.job.create`, `await depth()`; if not `null` and `> maxQueueDepth()`, set `Retry-After: 5`, build an error `Queue is full` with `status = 503`, and `return next(err)`.
