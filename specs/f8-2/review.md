# f8-2 Graceful shutdown: review

Scope: working tree on `feature/f8-2` vs `main`, checked against `specs/f8-2/spec.md`, `specs/f8-2/design.md`, `CLAUDE.md` and `SCOPE.md`.

The diff matches the design. Worker: module state, `_on_signal`, handlers installed after `basic_consume`, and `conn.close()` plus `shutdown complete` after `start_consuming()`. API: `closeServer`, the re-entry guard, the 8 s `unref`'d timer, steps in the order http, sweeper, rabbitmq, redis, prisma, per-step try/catch, `main().catch`. `rateLimit.close()` is the only change in that module.

Hard rules: Prisma schema untouched (1). The publish path is unchanged (2). Acks still come after the DB commit, and stop_consuming only runs from pika's event dispatch, never in the middle of `handle_message` (3). No new `requeue=True` in project code; `worker/worker.py:129` and `:152` still use `requeue=False` (4). Nothing in `SCOPE.md` is affected.

## MUST-FIX

None.

## SHOULD

- `api/src/server.js:52`: `err.name` / `err.code` are read inside the step `catch` without a guard. If a step rejects with `null`/`undefined` (non-Error rejection), the `catch` throws a TypeError. That skips the remaining steps and `shutdown complete`, and `shutdown()`'s promise rejects unhandled (Node 24 crashes on unhandled rejections). Use `err?.name`, `err?.code`.
- `api/src/server.js:84`: same issue in `main().catch`. A non-Error rejection makes the handler throw, and the result is an unhandled rejection instead of the `fatal error` log.
- `worker/worker.py:42`: `_conn.add_callback_threadsafe(...)` is called from a signal handler with no guard. If the first signal arrives after `start_consuming()` has returned for another reason (for example, the broker cancelled the consumer) and while or after `conn.close()` runs, pika raises a wrong-state error. That exception is raised at whatever line the main thread is on, which can be outside the `try` at `:197-200`, so the process exits non-zero with a traceback. Wrap the call in `try/except Exception` and log only the type name.
- `worker/worker.py:195-201`: if `start_consuming()` returns without a signal (broker-side consumer cancel), the worker logs `shutdown complete` with no `shutdown started` and exits 0. The log then wrongly looks like a clean shutdown. Consider logging `shutdown complete` only when `_stopping` is set, and a warning otherwise. Behaviour is otherwise unchanged from `main`.
- `api/src/middleware/rateLimit.js:72`: `c.quit()` rejects if the client is already in the `end` state, and while Redis is unreachable it waits in the offline queue until `commandTimeout` (1 s). Either case turns a normal shutdown with Redis down into `exit 1`. Consider falling back to `c.disconnect()` when `quit()` rejects, so a Redis outage does not fail the shutdown.

## NIT

- `api/src/server.js:21`: on Node 19+, `server.close()` already closes idle connections, so the explicit `closeIdleConnections()` right after it adds nothing. Keep-alive sockets that only become idle after their in-flight request finishes are not closed by this one call. They wait for `keepAliveTimeout` (5 s default), which uses most of the 8 s budget. Consider calling `closeIdleConnections()` again, or calling `closeAllConnections()` after a short grace period.
- `api/src/server.js:43`: every `require('../db')` in `src/` is lazy (`sweeper.js:17`, `routes/jobs.js:58,95`). If no request or sweep ever touched Prisma, the shutdown step creates a PrismaClient just to disconnect it. This is harmless, but the comment could say so.
- `api/src/server.js:25` and `:67`: the "never log err.message / URL" comment is duplicated. One module-level comment is enough.
- `api/src/server.js:76`: `logger.fatal({ err }, 'listen failed')` logs the whole `err`, which contradicts the rule stated at `:25`. This line predates the branch and is outside the f8-2 scope; flag it for a follow-up.
- `worker/worker.py:190`: `global _conn, _ch` sits in the middle of `main()`. Move it to the top of the function for readability.
- `worker/worker.py:196` / `design.md` Order of operations step 6: "The worker sends no nack". When pika's `BlockingChannel.basic_cancel` cancels a manual-ack consumer, it itself rejects/nacks with requeue any pending deliveries that were never dispatched. Project code still never passes `requeue=True` (rule 4 holds), but the comment and design wording should say the library does this so that nobody is misled.
- `PROGRESS.md`: f8-2 is ticked before `/validate` has run the acceptance criteria (compose stop, `Exited (0)`, smoke 20/20). Tick it only after validation passes.

## Follow-up (after review)

### Fixed

- The four SHOULD items:
  - `err?.name` and `err?.code` in `api/src/server.js` (shutdown step catch and `main().catch`).
  - The worker signal handler guards `add_callback_threadsafe`.
  - The worker logs `shutdown complete` only when a signal started the shutdown, and warns `consumer stopped without a signal` otherwise.
  - `rateLimit.close()` falls back to `disconnect()` when `quit()` fails.
- The `design.md` wording about pika's cancel (Order of operations, step 6).

### Tests updated

- Two f8-2 worker tests now set `_stopping`.
- One new worker test covers the warning path.
- The `rateLimit.close` test expects the `disconnect()` fallback.
- The publisher mocks in `api/tests/jobs.get.test.js` gained a `depth` stub. That test had been stale since F7.3 and stayed hidden because the real-database tests are skipped without `.env`.

### Kept as is (NIT items)

- Keep-alive timing: revisit in F9.3 rolling restarts.
- Lazy db comment.
- Duplicated comment.
- `"listen failed"` logs the whole `err`; this predates this branch. Follow up in F9.1.
- `global` placement in `main()`.
- `PROGRESS.md` is ticked at `/build`.

### Final results

- **API Jest:** 253 passed, none skipped, with `.env` loaded and the stack stopped; 234 passed, 19 skipped, without `.env`.
- **Worker pytest:** 161 passed with `.env`; 148 passed, 13 skipped, without `DATABASE_URL`.
- **Docker acceptance, run by hand after the fixes:**
  - `smoke.sh` printed `20/20 done` before and after the stop.
  - All three workers showed `Exited (0)`.
  - Each worker log ended with `shutdown complete`.
- **API on the host:** exited 0 after SIGTERM, with `shutdown started` and `shutdown complete` logged.

### Open observation

One earlier run, the first stop after a fresh image build, showed the three workers `Exited (137)` although `shutdown complete` was logged. It did not repeat in five later runs, and its cause was not found.
