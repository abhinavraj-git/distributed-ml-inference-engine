# f8-2 Graceful shutdown

## Goal

Handle SIGTERM cleanly in the worker and the API.

## Scope

- Worker, on SIGTERM:
  - Stop consuming.
  - Finish the current message.
  - Ack after commit.
  - Close the connection.
  - Exit 0.
  - Do not restructure the consume loop.
- API, on SIGTERM:
  - Stop accepting connections.
  - Stop the sweeper.
  - Close RabbitMQ, Redis and Prisma.
  - Exit 0.
- Both: log one line when shutdown starts and one line when it finishes.
- API: `main()` gets a `.catch` that logs a fatal error and exits 1.

## Out of scope

- Any change to the worker beyond signal handling.
- Restructuring the worker consume loop.
- Any change to `api/src/server.js` beyond the shutdown sequence and the `main()` `.catch`.
- Any change to `rateLimit.js` beyond exporting `close()`.
- Any file not listed under Files.

## Files

- `worker/worker.py` (edit: signal handling only)
- `api/src/server.js` (edit: shutdown sequence)
- `api/src/middleware/rateLimit.js` (edit: export `close()` so `server.js` can close the Redis client; nothing else changes)

## Acceptance criteria

1. `docker compose up -d --build --scale worker=3` succeeds.
2. `./scripts/smoke.sh` prints `20/20 done`.
3. `docker compose stop worker` runs.
4. `docker compose ps -a` shows each worker `Exited (0)`.
5. `docker compose logs --tail 20 worker` ends with the shutdown lines.
6. `docker compose up -d --scale worker=3` succeeds.
7. `./scripts/smoke.sh` still prints `20/20 done`.
