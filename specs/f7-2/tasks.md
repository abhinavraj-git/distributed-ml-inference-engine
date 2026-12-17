# f7-2 Tasks

- [x] 1. Run `npm install ioredis` in `api/` (it exits by itself). Confirm `ioredis` is added to `dependencies`. (`api/package.json`, `api/package-lock.json`)
- [x] 2. In the installed ioredis docs (`api/node_modules/ioredis` README or `built/` typings), confirm three things. Record the findings as a short comment at the top of the limiter. (`api/node_modules/ioredis`, read only)
  - The shape `multi().exec()` returns: `[[err, value], ...]`, or `null` when aborted.
  - A command sent before the connection is ready waits in the offline queue (`enableOfflineQueue` defaults to `true`) instead of failing.
  - `commandTimeout` and `maxRetriesPerRequest` bound that wait.
- [x] 3. Add the pure `parseRateLimit(raw)`. It returns an integer when `String(raw).trim()` matches `/^[1-9]\d*$/`, otherwise `null`. Export it. (`api/src/config.js`)
- [x] 4. Add `'REDIS_URL'` to `REQUIRED`. In `loadConfig`, compute `rateLimitPerMin = parseRateLimit(process.env.RATE_LIMIT_PER_MIN)`. If it is `null`, call `logger.fatal('RATE_LIMIT_PER_MIN must be a positive whole number')` and `process.exit(1)`. Add `redisUrl` and `rateLimitPerMin` to the returned object. Never log the URL or the value. (`api/src/config.js`)
- [x] 5. Create the limiter. (`api/src/middleware/rateLimit.js`)
  - `getClient()` builds one cached `new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1, commandTimeout: 1000, connectTimeout: 2000 })` on first use, with no `enableOfflineQueue` override and a silent `client.on('error', () => {})`.
  - `windowFor(now)` returns `{ minute: Math.floor(now / 60000), retryAfter: Math.ceil((60000 - (now % 60000)) / 1000) }`.
  - `createRateLimiter({ getClient, getLimit, now = Date.now })` returns an async middleware that:
    - builds the key `rl:${req.apiKey}:${minute}` from a single `now()` call;
    - runs `multi().incr(key).expire(key, 60).exec()` inside try/catch;
    - treats a `null` result or any per-command error as a Redis error;
    - when `count > limit`, sets `Retry-After` to `String(retryAfter)` and calls `next(err)` with message `'Rate limit exceeded'` and `status = 429`;
    - otherwise calls `next()`.
  - On a Redis error it logs one `logger.warn({ name: err.name, code: err.code }, 'rate limiter unavailable, allowing request')`, then calls `next()`. It never logs the key, the URL, `err.message` or the whole `err`.
  - `rateLimit` is `createRateLimiter({ getClient, getLimit: () => parseRateLimit(process.env.RATE_LIMIT_PER_MIN) })`.
  - Exports: `{ rateLimit, createRateLimiter, windowFor }`.
- [x] 6. Mount the limiter after the key check and before the router: `app.use('/jobs', requireApiKey, rateLimit, require('./routes/jobs'))`. (`api/src/app.js`)
- [x] 7. Add `redis: { condition: service_healthy }` to `api.depends_on`. (`docker-compose.yml`)
- [x] 8. Add a bullet for a token bucket limiter, which smooths bursts at window edges. (`IDEAS.md`)
- [x] 9. Check that no `logger` call in `api/src` logs `req.apiKey`, the `rl:` key, `REDIS_URL` or `err.message` from Redis. (`api/src/`)

Acceptance checks, starting the server, curl, redis-cli, and writing or running tests belong to `/validate` only.
