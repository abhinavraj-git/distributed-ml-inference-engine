# f7-3 Queue-depth backpressure — review

Scope reviewed: `git diff main` including uncommitted changes (`api/src/config.js`, `api/src/queue/publisher.js`, `api/src/routes/jobs.js`, tests, `PROGRESS.md`), checked against `specs/f7-3/spec.md`, `specs/f7-3/design.md` and the CLAUDE.md hard rules.

## MUST-FIX

MUST-FIX: none

Checked and found correct:
- Order is validate, then `depth()`, then insert, then publish (`api/src/routes/jobs.js:40-63`). A 503 returns before `prisma.job.create`, so it leaves no row. Hard rule 2 (write before publish) still holds.
- `depth()` never rejects (`api/src/queue/publisher.js:177-192`), and a late `work` rejection after a timeout is caught (`api/src/queue/publisher.js:154`). Express 5 forwards any other async error from `createJob`.
- `checkQueue` runs on a separate plain channel (`api/src/queue/publisher.js:129-145`), so a broker channel close cannot affect the confirm channel used by `publish()`.
- Logs carry only `name` and `code` (`api/src/queue/publisher.js:140,185`). They never include the URL or `err.message`.
- `MAX_QUEUE_DEPTH` is required, has no default, must be a positive whole number, and causes a fatal exit that names the variable (`api/src/config.js:43-47`). `.env.example:6` already has it and was not duplicated.
- `Retry-After: 5` is fixed. The comparison is strictly `>`, which matches "deeper than".

## SHOULD / NIT

- `api/src/middleware/errors.js:16-21` (affects `api/src/routes/jobs.js:52-54`): for any status of 500 or above, the handler replaces the message with `Internal Server Error` and logs at `error` level with the whole `err`. Every backpressure rejection therefore returns `{"error":"Internal Server Error"}` instead of `Queue is full`, and under sustained overload it writes one error-level log line per request. This matches the design ("JSON from the existing errorHandler"), but consider passing through 503 messages, or marking the error as expected (for example `err.expose = true`) and logging it at `warn`.
- `api/src/queue/publisher.js:163-167`: when a check times out, `depthChannel` is kept. amqplib serializes RPCs per channel, so a `checkQueue` that never gets a reply leaves the channel blocked, and every later check also times out. The API fails open with one warning per second until the connection resets. Consider closing or dropping `depthChannel` when the timeout wins.
- `api/src/queue/publisher.js:196-201`: `close()` sets `inflight = null` but cannot cancel a `fetchDepth()` that is already running. When that fetch settles, its `.then`/`.finally` (`:180,190`) set `cachedDepth` and `checkedAt` again after the close. Likewise, a `createChannel()` still pending in `getDepthChannel()` (`:133-139`) can assign `depthChannel` after `close()`. This has no effect in production (it only matters at shutdown) but could make tests flaky. A generation counter checked in the callbacks would fix it.
- `api/src/routes/jobs.js:9-11`: `maxQueueDepth()` parses `process.env` on every request even though `loadConfig()` already returns `maxQueueDepth`. This matches the design and the rate limiter pattern. Small duplication only.
- `api/src/config.js:13,59`: the `parseRateLimit` alias exists only for backward compatibility. In a later cleanup, consider changing `api/src/middleware/rateLimit.js` to use `parsePositiveInt` and removing the alias.
- `api/src/queue/publisher.js:128`: the comment "Never log the URL or err.message" is copied from `connectWithRetry` (`:29`). It applies to the whole module, so state it once at the top of the file.
- `api/tests/setup/redis.js:1`: this file now also sets `MAX_QUEUE_DEPTH`, which is not related to Redis. Consider renaming it (for example `setup/env.js`) or splitting the env defaults out.
- `api/tests/apiKey.test.js:49`, `api/tests/jobs.gaps.test.js:20`, `api/tests/rateLimit.test.js:422`: the same publisher mock literal is repeated in each file. A shared test helper would cut down on edits the next time the publisher's exports change.

## Follow-up (after review)

- **Fixed:** none. 17 existing tests were updated for the new `MAX_QUEUE_DEPTH` variable and the `depth` export.
- **Kept as is:** all 8 NICE items:
  1. 503 message hidden by the error handler
  2. Stuck depth channel after a timeout
  3. `close()` race at shutdown
  4. `maxQueueDepth` parsing per request
  5. `parseRateLimit` alias
  6. Copied comment
  7. `redis.js` setup file name
  8. Repeated publisher mock
- **Test counts:** 10 suites, 190 passed, 19 skipped.
- **Live check:** 6 × 202, 4 × 503 with `Retry-After: 5`, 6 rows in `jobs`.
