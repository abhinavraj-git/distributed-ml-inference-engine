# f7-2 Redis rate limiter: review

Scope reviewed: `git diff main` (api/src/app.js, api/src/config.js, api/tests/config.test.js, api/package.json, api/package-lock.json, docker-compose.yml, IDEAS.md, PROGRESS.md) plus untracked api/src/middleware/rateLimit.js, api/tests/rateLimit.test.js, api/tests/setup/redis.js, measured against specs/f7-2/spec.md, specs/f7-2/design.md and the CLAUDE.md hard rules.

Verdict: no blocking issues. The code matches the design on every point. It sends a single MULTI with INCR and EXPIRE 60, builds the key as `rl:<apiKey>:<minute>` from one `now()` call, and returns 429 through `errorHandler` with a `Retry-After` header. It fails open with a single `{name, code}` warning. The client is created lazily, uses bounded timeouts and has a silent `'error'` listener. The wiring order is requireApiKey, then rateLimit, then the router. `REDIS_URL` is in `REQUIRED`, and `RATE_LIMIT_PER_MIN` is validated with a fatal error that names the variable. The api service waits for redis to be `service_healthy`, and IDEAS.md has the token bucket entry. No key value, `rl:` key or `REDIS_URL` is logged. Hard rules 1 to 4 are not affected, since the router's write-then-publish order is unchanged.

## MUST-FIX

None.

Notes on the checks behind this:
- api/src/middleware/rateLimit.js:39-53: every Redis failure takes the fail-open path. This covers a throwing `getClient`, a rejected `exec`, a `null` (aborted) result and any per-command error. `next()` is called outside the `try`, so an error thrown downstream cannot cause a second `next()` call. Nothing can hang or crash here.
- api/src/middleware/rateLimit.js:51: the warning logs only `err.name` and `err.code`. The tests at api/tests/rateLimit.test.js:292-308 check this with URL and key text placed inside `err.message`.
- api/src/middleware/errors.js:19: the 429 path logs `err` with the message "Rate limit exceeded". That message contains no key or URL.

## NICE-TO-HAVE

- api/src/middleware/rateLimit.js:54: (the known point) `count > getLimit()`. If `RATE_LIMIT_PER_MIN` becomes invalid at runtime, `getLimit()` returns `null`, so `count > null` is `count > 0`, and every `/jobs` request gets 429. That is fail closed, the opposite of the fail-open behavior used for Redis errors. Today `loadConfig` (api/src/config.js:36-40) checks the value at startup and `process.env` does not change in production, so this path cannot be reached in practice. Not a blocker. Ways to harden it: (a) if the limit is `null`, log one warning without the value and call `next()`, or (b) pass `config.rateLimitPerMin` from `loadConfig` into `createRateLimiter`, so the value is parsed once and the per-request re-parse goes away (see next item).
- api/src/config.js:44-47: `loadConfig` returns `redisUrl` and `rateLimitPerMin`, but nothing reads them. api/src/middleware/rateLimit.js:15 and :66 read `process.env` again. The design asks for this (it follows the apiKey.js pattern), but it means two sources of truth and a regex parse on every request. Later, inject the values from `config` instead.
- api/src/middleware/rateLimit.js:1-7 and specs/f7-2/design.md:34: the design says "ioredis 5.x" but ioredis 6.2.0 is installed. The header comment says the `exec()` shape, the offline queue and `commandTimeout` were checked against 6.2.0, so the behavior is fine. Update the design text to say 6.x so the two agree.
- api/src/middleware/rateLimit.js:41: `EXPIRE key 60` runs on every request, so each request pushes the TTL forward and a busy key can outlive its minute by up to 60 s. This is harmless because the key name changes each minute. `EXPIRE key 60 NX` (Redis 7) would set the TTL only once.
- api/src/middleware/rateLimit.js:51: while Redis is down, every `/jobs` request logs one warning, which can flood the log under load. The design accepts this. Possible follow-up: log at most once per interval, or only on a state change.
- api/src/middleware/rateLimit.js:34: the destructuring alias `getClient: clientFor` exists only to avoid shadowing the module-level `getClient`. Renaming the module-level function (for example `defaultClient`) would make this easier to read.
- api/src/middleware/rateLimit.js:11-24: the cached client is never closed with `quit()`. That is fine for now, but f8-2 (graceful shutdown) will need an exported `close()`.
- api/package.json:32-40 and api/tests/setup/redis.js:9-46: the global `jest.mock('ioredis')` and the env defaults apply to every suite, so no Jest test touches real Redis. Only the manual acceptance run covers the real ioredis offline-queue and `commandTimeout` behavior. An optional integration test, skipped unless `REDIS_URL` points at a live Redis, would protect that path from regressions.
- api/tests/setup/redis.js:7: the default `RATE_LIMIT_PER_MIN=1000000` hides the limiter from older suites. That is intended, but add a comment saying that suites testing limits must set the variable themselves. rateLimit.test.js already does.

## Follow-up (after review)

### Fixed

- `design.md`: the ioredis version wording now says ioredis 6.x (6.2.0 is installed) instead of 5.x.

### Kept as is

The other eight NICE-TO-HAVE items are unchanged:

1. A null limit at runtime would give 429. `loadConfig` rejects an invalid `RATE_LIMIT_PER_MIN` at startup.
2. `loadConfig` returns `redisUrl` and `rateLimitPerMin`, but nothing reads them.
3. `EXPIRE` runs on every request.
4. One warning per request while Redis is down.
5. The `getClient: clientFor` alias name.
6. No `close()` for the Redis client. f8-2 (graceful shutdown) will need it.
7. No Jest test against real Redis.
8. The default `RATE_LIMIT_PER_MIN` in the setup file needs a comment.

### Tests

- API: 9 suites, 164 passed, 0 skipped, with `.env` loaded.
- Live checks:
  - 61 requests gave 60 × 202 and 1 × 429.
  - The 429 carried `Retry-After`.
  - The key `rl:demo-key-1:<minute>` had a TTL of 60.
- `api/tests/rateLimit.test.js`, `api/tests/setup/redis.js` and the `config.test.js` updates were made by `/validate`, not `/build`.
