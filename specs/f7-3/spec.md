# f7-3 Queue-depth backpressure

## Goal

Return 503 when `inference.jobs` is deeper than `MAX_QUEUE_DEPTH`.

## Scope

- Add `depth()` to `api/src/queue/publisher.js`, using amqplib `checkQueue` on `inference.jobs`. Check the installed amqplib version's docs for what `checkQueue` returns.
- Cache the depth for 1 second.
- Over the limit: 503 JSON with a `Retry-After` header set to a fixed whole number of seconds.
- The 503 is returned before any database insert, so a rejected job leaves no row.
- Order in the route: (API key and rate limit already ran) → validate → depth → insert.
- `MAX_QUEUE_DEPTH` is required, has no default, and must be a positive whole number. Otherwise startup fails and the error names the variable.

## Out of scope

- Anything not listed in Scope.

## Files

- `api/src/queue/publisher.js` (edit: add `depth()` using `checkQueue`)
- `api/src/routes/jobs.js` (edit: check depth before inserting)
- `api/src/config.js` (edit: read `MAX_QUEUE_DEPTH`)

## Acceptance criteria

1. Set `MAX_QUEUE_DEPTH=5` in `.env`.
2. `docker compose stop worker`
3. `docker compose up -d --build --force-recreate api`
4. `for i in $(seq 10); do curl -s -o /dev/null -w '%{http_code}\n' -H 'Content-Type: application/json' -H 'X-API-Key: demo-key-1' -d '{"text":"hello"}' http://localhost:3000/jobs; done | sort | uniq -c` shows a mix of `202` and `503`. A few more than 5 may pass because of the cache.
5. `SELECT count(*) FROM jobs` equals the number of `202`s.
6. Clean up: restore `MAX_QUEUE_DEPTH=5000`, purge `inference.jobs`, delete the test rows, then `docker compose up -d --force-recreate --scale worker=3`.
