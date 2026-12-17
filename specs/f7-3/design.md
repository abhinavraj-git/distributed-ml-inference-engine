# f7-3 Queue-depth backpressure — design

## Context

`POST /jobs` accepts work even when `inference.jobs` is backed up. f7-3 rejects new jobs with 503 when the queue is deeper than `MAX_QUEUE_DEPTH`, before any DB insert. Once approved, this design is written to `specs/f7-3/design.md`.

Facts checked in the installed code:
- amqplib 2.4.2: `checkQueue(queue)` is a passive `queue.declare` RPC that resolves to `{ queue, messageCount, consumerCount }`. If it fails (for example 404 because the queue is missing), the broker **closes the channel** the call was made on. It has no timeout of its own.
- `publisher.js` holds one confirm channel, used by `publish()`. Topology is declared in `init()`.
- `config.js` already has `parseRateLimit` (matches a positive whole number, otherwise returns null), and the `loadConfig()` fatal-exit pattern.
- The route sends errors through `next(err)` with `err.status`, as the rate limiter does for 429.

## Modules

| File | Change |
|---|---|
| `api/src/config.js` | Add `parsePositiveInt` (same regex as `parseRateLimit`, which becomes an alias so existing imports and tests still work). `loadConfig()` validates `MAX_QUEUE_DEPTH`; when the value is invalid, it logs a fatal `MAX_QUEUE_DEPTH must be a positive whole number` and calls `process.exit(1)`. The returned config gains `maxQueueDepth`. |
| `api/src/queue/publisher.js` | Add `depth()`, built on a **separate plain channel** (`conn.createChannel()`), so a failed `checkQueue` can never close the confirm channel that `publish()` uses. It has a 1 s cache, single-flight and a timeout. |
| `api/src/routes/jobs.js` | `createJob`: validate → depth check → insert → publish. Over the limit, it sets `Retry-After` and returns a 503 through `next(err)`. |
| `.env.example` | Contains `MAX_QUEUE_DEPTH=5000`. The line is already present, so `/build` only confirms it and does not add a duplicate. |

## Functions

**config.js**
- `parsePositiveInt(raw) → number | null`. `parseRateLimit = parsePositiveInt`. Both are exported.

**publisher.js** (new module state: `depthChannel`, `cachedDepth`, `checkedAt`, `inflight`)
- `DEPTH_TTL_MS = 1000`, `DEPTH_TIMEOUT_MS = 1000`.
- `getDepthChannel()`: if `depthChannel` is not set and `connection` is set, it creates the channel with `connection.createChannel()`. It attaches `error` and `close` handlers that log name and code only and set `depthChannel = null` when the closed channel is still the current one. It throws if there is no connection.
- `fetchDepth()`: `checkQueue(JOBS_QUEUE)` races a `DEPTH_TIMEOUT_MS` timer, and the call resolves to `messageCount`. The timer is cleared with `clearTimeout` in a `finally` once the race settles, whether it succeeded, failed or timed out.
- `depth() → Promise<number | null>`:
  1. If `Date.now() - checkedAt < DEPTH_TTL_MS`, return `cachedDepth` (which may be null after a failure).
  2. If `inflight` is set, return it. This is the single-flight step: requests that arrive together share one call.
  3. Otherwise set `inflight = fetchDepth()`:
     - On success: `cachedDepth = messageCount`.
     - On failure: `cachedDepth = null` and one `logger.warn({ name, code }, 'queue depth unavailable, allowing request')`, with no URL and no message.
     - In `finally`: `checkedAt = Date.now()` and `inflight = null`.
  4. `depth()` never rejects.
- `close()` also closes `depthChannel` and resets the cache state.
- Exports: `{ init, publish, depth, close }`.

**jobs.js**
- `RETRY_AFTER_SECONDS = 5`, a fixed whole number.
- `maxQueueDepth()` returns `parsePositiveInt(process.env.MAX_QUEUE_DEPTH)`. It is read the same way as the rate limiter's limit, and startup already guarantees the value is valid.
- `createJob`:
  1. Validate with Zod (unchanged); invalid input gets a 400.
  2. `const d = await depth()`. If `d !== null && d > maxQueueDepth()`: `res.set('Retry-After', '5')`, `err.status = 503`, message `Queue is full`, then `return next(err)`.
  3. `prisma.job.create(...)`
  4. `publishJob(...)` (unchanged), then respond 202.

## Order of operations

`requireApiKey` → `rateLimit` (both in `app.js`, unchanged) → Zod validate → `depth()` (cached, at most one `checkQueue` per second) → reject with 503 **or** insert the row → publish → 202.

A rejected job never reaches `prisma.job.create`, so it leaves no row.

## Error handling

- `checkQueue` rejects, times out, there is no connection, or the channel is closed: `depth()` resolves to null and the request is allowed through (fail open). The failure is cached for 1 s, so a down broker costs at most one call and one warning per second. The job is saved first and republished later.
- `checkQueue` runs on its own channel. If the broker closes that channel, only `depthChannel` is cleared, and the next check opens a new one. The confirm channel and `publish()` are untouched.
- Logs carry only `name` and `code`, never the URL, `err.message` or the whole `err`.
- An invalid or missing `MAX_QUEUE_DEPTH` makes startup log a fatal error that names the variable, then exit with code 1. There is no default.
- The 503 body is JSON from the existing `errorHandler` (as with the 429), and the response carries `Retry-After: 5`.

## How each acceptance criterion is met

1. `MAX_QUEUE_DEPTH=5` in `.env`: `loadConfig` accepts it, and the route reads 5.
2. Workers stopped: nothing drains `inference.jobs`, so the depth grows by one for each accepted job.
3. Rebuild and recreate the api: the new code and env are loaded.
4. The 10-request loop waits 1.1 s between requests (`sleep 1.1` after each `curl`), so every request reads a fresh depth past the 1 s cache. With `inference.jobs` empty at the start, requests 1–6 see depths 0–5 (not above 5) and get 202. Requests 7–10 see a depth of 6 and get 503. Expected: 6 × `202` and 4 × `503`.
5. `SELECT count(*) FROM jobs` returns 6, because each 503 returns before `prisma.job.create`. This assumes the table and the queue both start empty.
6. Cleanup is the operational steps in the spec. No code is involved.

All acceptance checks, service starts and tests are run by `/validate` only. `/tasks` and `/build` must not run them.
