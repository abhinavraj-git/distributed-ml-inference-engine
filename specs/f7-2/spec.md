# f7-2 Redis rate limiter

## Goal

Add a fixed-window rate limiter in `api/src/middleware/rateLimit.js`.

## Scope

- Redis key `rl:<apiKey>:<minute>`, where `minute = Math.floor(Date.now() / 60000)`.
- `INCR` and `EXPIRE` are sent together in one `MULTI`. Check the installed ioredis version's docs for the shape `exec()` returns.
- Over the limit (count above `RATE_LIMIT_PER_MIN`): 429 JSON with a `Retry-After` header giving the whole seconds until the current minute ends.
- Runs on the `/jobs` routes only, right after `requireApiKey` and before validation.
- `REDIS_URL` is required and has no default.
- `RATE_LIMIT_PER_MIN` must be a positive whole number.
- If either variable is invalid, startup fails and the error names the variable.
- Never log key values.
- `api` waits for `redis` to be `service_healthy`.
- Add the token bucket to `IDEAS.md`.

## Out of scope

- The token bucket algorithm (noted in `IDEAS.md` only).

## Files

- `api/src/middleware/rateLimit.js` (create)
- `api/src/app.js` (edit: wire it after the API key check)
- `api/src/config.js` (edit: `REDIS_URL`, `RATE_LIMIT_PER_MIN`)
- `api/package.json` (add `ioredis`)
- `docker-compose.yml` (edit: `api` depends_on `redis` with `service_healthy`)
- `IDEAS.md` (add the token bucket)

## Acceptance criteria

1. `docker compose up -d --build api`
2. `for i in $(seq 61); do curl -s -o /dev/null -w '%{http_code}\n' -H 'Content-Type: application/json' -H 'X-API-Key: demo-key-1' -d '{"text":"hello"}' http://localhost:3000/jobs; done | sort | uniq -c` prints 60 × `202` and 1 × `429`. Rerun if a minute boundary falls mid-loop.
3. `docker compose exec redis redis-cli --scan --pattern 'rl:*'` lists at least one key.
