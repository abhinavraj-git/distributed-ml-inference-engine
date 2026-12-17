# f7-2 Redis rate limiter — design

## Context

`/jobs` has API key auth (f7-1) but no limit on how often each key can call it. This feature adds a fixed-window, per-key, per-minute limit stored in Redis. If Redis fails, requests are let through (fail open).

## Modules

| File | Change |
|---|---|
| `api/src/middleware/rateLimit.js` | **create**: lazy ioredis client, `createRateLimiter`, default `rateLimit` |
| `api/src/config.js` | add `REDIS_URL` to `REQUIRED`; add and export `parseRateLimit`; `loadConfig` validates `RATE_LIMIT_PER_MIN` and returns `redisUrl` and `rateLimitPerMin` |
| `api/src/app.js` | `app.use('/jobs', requireApiKey, rateLimit, require('./routes/jobs'))` |
| `api/package.json` | add `ioredis` (via `npm install ioredis` in `/build`) |
| `docker-compose.yml` | `api.depends_on.redis: { condition: service_healthy }` (`REDIS_URL` is already in `x-app-env`; `RATE_LIMIT_PER_MIN` comes from `.env`) |
| `IDEAS.md` | bullet: token bucket limiter (smooth bursts at window edges) |

## Functions

**config.js**
- `parseRateLimit(raw)` returns an integer when `String(raw).trim()` matches `/^[1-9]\d*$/`, otherwise `null`. This rejects `0`, negatives, decimals, empty values and junk.
- `loadConfig()`:
  - A missing `REDIS_URL` fails through the existing `REQUIRED` check, whose message names the variable.
  - If `parseRateLimit(process.env.RATE_LIMIT_PER_MIN) === null`, it calls `logger.fatal('RATE_LIMIT_PER_MIN must be a positive whole number')` and `process.exit(1)`.
  - Neither the URL nor the value is ever logged.

**rateLimit.js**
- `getClient()` creates one `new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1, commandTimeout: 1000, connectTimeout: 2000 })` on first use and caches it. `enableOfflineQueue` keeps its default (`true`). The client is created on the first request, so that request's `MULTI` has to wait in the offline queue until the connection is ready; with the queue off, the first request after startup would fail, get through uncounted, and the 61-request check would give 61 × 202. The client also attaches a silent `client.on('error', () => {})` listener, so connection errors never crash the process or flood the log; the per-request warning covers them.
- `/build` confirms in the installed ioredis docs (README or `built/` typings) that a command sent before the connection is ready waits in the offline queue instead of failing. It also confirms that `commandTimeout` and `maxRetriesPerRequest` bound that wait.
- `windowFor(now)` returns `{ minute: Math.floor(now / 60000), retryAfter: Math.ceil((60000 - (now % 60000)) / 1000) }`. `retryAfter` is a whole number from 1 to 60.
- `createRateLimiter({ getClient, getLimit, now = Date.now })` returns `async (req, res, next)`:
  1. Compute `key = \`rl:${req.apiKey}:${minute}\`` from a single `now()` call.
  2. Run `results = await getClient().multi().incr(key).expire(key, 60).exec()` inside a try block.
  3. Check the `exec()` shape. In ioredis 6.x (6.2.0 is installed) it is `[[err, value], [err, value]]`, or `null` if the transaction was aborted. `/build` confirms this against the installed version's README or `built/` typings before coding. A `null` result or any per-command `err` is treated as a Redis error.
  4. `count = results[0][1]`. If `count > limit`: `res.set('Retry-After', String(retryAfter))`, build `err = new Error('Rate limit exceeded')` with `err.status = 429`, and call `next(err)`. The existing `errorHandler` sends `429 {"error":"Rate limit exceeded"}`.
  5. Otherwise call `next()`.
- `rateLimit` is `createRateLimiter({ getClient, getLimit: () => parseRateLimit(process.env.RATE_LIMIT_PER_MIN) })`. It reads the env on each call, following the `apiKey.js` pattern.
- Exports: `{ rateLimit, createRateLimiter, windowFor }`. Tests can inject a fake client and clock.

## Order of operations (per `/jobs` request)

1. `express.json()`, then the request logger.
2. `requireApiKey`: 401 on a bad or missing key, otherwise sets `req.apiKey`.
3. `rateLimit`: one `MULTI` (INCR + EXPIRE 60). If the count is above the limit it returns 429 with `Retry-After`.
4. Router: zod validation, then write the job, then publish (hard rule 2 is unchanged).

INCR and EXPIRE always go in the same `MULTI`, so every `rl:*` key gets a TTL. The key name also rolls over each minute.

## Error handling

- **Redis error** (connection refused, offline, timeout, aborted or per-command error in `exec`): log one `logger.warn({ name: err.name, code: err.code }, 'rate limiter unavailable, allowing request')`, then `next()` (fail open). The log never includes the key, the URL, `err.message` or the whole `err`.
- **No hang:** two settings limit how long a request can wait. `commandTimeout: 1000` rejects any command that has no reply within 1 s, including one still waiting in the offline queue. `maxRetriesPerRequest: 1` rejects queued commands after one failed reconnect, which stops long retry loops. A rejected command takes the fail-open path above.
- **No crash:** a silent `'error'` listener on the client, and every `await` is inside try/catch.
- **Startup:** an invalid `REDIS_URL` or `RATE_LIMIT_PER_MIN` stops the process with `exit(1)` and a fatal message that names the variable.
- **Never logged:** API keys, the `rl:` key names and `REDIS_URL`.

## After approval

Overwrite `specs/f7-2/design.md` with this revised plan.

## Task boundaries

- `/build` makes the file edits above and runs `npm install ioredis` (it exits by itself).
- Only `/validate` starts the stack, runs curl or redis-cli, and writes or runs tests. Existing `config.test.js` and `app.test.js` may need `REDIS_URL` / `RATE_LIMIT_PER_MIN` set, or the injected `createRateLimiter`; `/validate` handles that.

## Acceptance criteria → how met

1. **`docker compose up -d --build api` starts.** The `api` service waits for `redis` to be healthy, `REDIS_URL` comes from `x-app-env`, and `RATE_LIMIT_PER_MIN=60` comes from `.env`, so `loadConfig` passes.
2. **61 POSTs give 60 × 202 and 1 × 429.** The first call creates the client, and its `MULTI` waits in the offline queue until the connection is ready, so it is counted. Calls 1–60 bring the count to 60 or less, which is not over the limit, so the request continues to the router and gets 202. Call 61 brings it to 61, which is over 60, so it gets 429. A loop that crosses a minute boundary starts a new key, which is why the criterion says to rerun.
3. **`redis-cli --scan --pattern 'rl:*'` lists a key.** The key `rl:demo-key-1:<minute>` exists with a TTL of 60 s or less, so it is present right after the loop.
