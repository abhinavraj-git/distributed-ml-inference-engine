# f8-2 Graceful shutdown: design

## Context

`docker compose stop` sends SIGTERM. Right now the worker has no handler. It runs as PID 1, so it ignores SIGTERM and Docker kills it after 10 s (exit 137), possibly in the middle of a message. The API's `shutdown()` stops the sweeper and then exits straight away. It leaves the HTTP server, RabbitMQ, Redis and Prisma open, and `main()` has no `.catch`. This feature adds a clean shutdown to both. Only the shutdown path changes. The process must never exit while holding an unacked message.

## Constraints

- Never exit while holding an unacked message.
- Change only the shutdown path. Do not restructure the worker consume loop.
- `/tasks` and `/build` do not run containers, `docker compose`, `sleep`, `curl`, the server or a worker. They do not write or run tests. `/validate` does all of that, and its test-writer writes the tests.

## Modules

| File | Change |
|---|---|
| `worker/worker.py` | Add signal handling: a module-level state and a handler. `main()` installs the handlers and closes the connection after `start_consuming()` returns. |
| `api/src/server.js` | Rewrite `shutdown()` into the full sequence. Keep the `app.listen` return value. Add `main().catch`. |
| `api/src/middleware/rateLimit.js` | **One small addition, outside the spec's file list:** export `close()`. The ioredis client is private to this module, so `server.js` has no other way to close Redis. Nothing else in this file changes. |

## Functions

### worker/worker.py
- Module state: `_conn = None`, `_ch = None`, `_stopping = False`.
- `_on_signal(signum, frame)`:
  - If `_stopping` is already set, return. A second signal is ignored.
  - Otherwise set `_stopping`, log `shutdown started signal=<name>`, then call `_conn.add_callback_threadsafe(_ch.stop_consuming)`.
  - pika does not run this callback in the middle of a message. It runs it only from the connection's event dispatch, after the current `handle_message` has returned. By then `handle_message` has committed and acked (or nacked) as it does today, so `stop_consuming` never cuts a message in half.
- `main()` keeps all its existing lines. After `basic_consume` it sets `_conn`/`_ch` and calls `signal.signal(SIGTERM, _on_signal)` and `signal.signal(SIGINT, _on_signal)`. When `start_consuming()` returns, it calls `conn.close()` and logs `shutdown complete`. `main()` then returns and the process exits 0.

### api/src/server.js
- `let server = null;` set from `server = app.listen(...)`.
- `let shuttingDown = false;` guards against re-entry.
- `closeServer()`: wraps `server.close()` in a promise, then calls `server.closeIdleConnections()`. `server.close()` stops accepting connections and waits for in-flight requests. It resolves at once if `server` is null or the server is not running.
- `shutdown(signal)` runs these steps in order:
  1. Log `{signal}` `shutdown started`.
  2. Start an 8 s `unref`'d force-exit timer that logs fatal and exits 1. This stays under Docker's 10 s grace period.
  3. `await closeServer()`.
  4. `await sweeper.stop()`. This waits for any sweep in flight, which may be publishing.
  5. `await publisher.close()` (RabbitMQ).
  6. `await rateLimit.close()` (Redis `quit()`).
  7. `await require('./db').$disconnect()` (Prisma).
  8. Log `shutdown complete`, then exit 0, or exit 1 if a step failed.
- `main().catch((err) => { logger.fatal({ name: err.name, code: err.code }, 'fatal error'); process.exit(1); })`.

### api/src/middleware/rateLimit.js
- `async function close() { const c = client; client = null; if (c) await c.quit(); }`, added to the exports.

## Order of operations

**Worker:**
1. SIGTERM arrives.
2. The handler sets the flag, logs, and schedules `stop_consuming`.
3. The current message finishes its claim, predict and commit, then the ack.
4. pika runs `stop_consuming`, which cancels the consumer.
5. `start_consuming` returns.
6. `conn.close()` runs. The broker requeues anything still unacked, which with prefetch=1 is at most a message delivered between the ack and the cancel. pika's cancel (`stop_consuming`) may itself return undelivered messages to the queue; project code never passes `requeue=True`.
7. Log `shutdown complete`. Exit 0.

**API:** the HTTP server closes first, because in-flight requests still use the other clients. Then the sweeper stops, because it publishes. Then RabbitMQ, then Redis, then Prisma. Then exit.

## Error handling

- **Worker:**
  - A second signal is ignored.
  - If `conn.close()` raises (for example, the broker is already gone), the error is caught and its type name is logged. It still logs `shutdown complete` and exits 0: the broker already counts the closed connection's unacked messages as returned.
  - A signal before the handlers are installed (model load or connect) keeps today's behaviour. No message is held at that point.
- **API:**
  - Each step has its own try/catch that logs `{step, name, code}`. Like the existing code, it never logs `err.message` or a URL. The remaining steps still run, and the process exits 1 if any step failed.
  - If the sequence hangs, the force-exit timer ends the process.
  - `shuttingDown` makes a second signal a no-op.
  - `main().catch` handles any startup rejection that the existing inner handlers miss.

## Acceptance criteria

| # | Criterion | Met by |
|---|---|---|
| 1 | `docker compose up -d --build --scale worker=3` succeeds | No startup path changes, apart from installing the signal handlers. |
| 2 | `smoke.sh` prints `20/20 done` | The consume loop and ack order are unchanged. |
| 3 | `docker compose stop worker` runs | Each worker's handler stops it gracefully, well inside the 10 s grace period. |
| 4 | `docker compose ps -a` shows each worker `Exited (0)` | `main()` returns normally after `conn.close()`, so no SIGKILL (137) is needed. |
| 5 | `logs --tail 20 worker` ends with the shutdown lines | Each worker's last two lines are `shutdown started …` and `shutdown complete`. |
| 6 | `docker compose up -d --scale worker=3` succeeds | Workers start as before. |
| 7 | `smoke.sh` still prints `20/20 done` | Nothing was lost: a message unacked at stop was requeued by the broker when the connection closed. |

## Verification (run by /validate only)

Run the acceptance commands above in order. Optionally, `docker compose stop api` should log `shutdown started` and `shutdown complete` and show `Exited (0)`.
