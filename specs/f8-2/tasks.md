# f8-2 Graceful shutdown: tasks

/build does not run containers, docker compose, sleep, curl, the server or a worker, and does not write or run tests.

- [x] 1. Add module state `_conn = None`, `_ch = None`, `_stopping = False` and `import signal`. Files: `worker/worker.py`
- [x] 2. Add `_on_signal(signum, frame)`: ignore if `_stopping`; set `_stopping`; log `shutdown started signal=<name>`; `_conn.add_callback_threadsafe(_ch.stop_consuming)`. Files: `worker/worker.py`
- [x] 3. In `main()`, after `basic_consume` and before `start_consuming()`: set `_conn`/`_ch`, install the handler for SIGTERM and SIGINT. Keep every existing line. Files: `worker/worker.py`
- [x] 4. In `main()`, after `start_consuming()` returns: `conn.close()` in try/except (log the error type name only), then log `shutdown complete`. Files: `worker/worker.py`
- [x] 5. Add `async close()` that quits the ioredis client if created and resets it to null; add it to the exports. Nothing else changes. Files: `api/src/middleware/rateLimit.js`
- [x] 6. Keep the `app.listen` return value in `let server`; add `let shuttingDown = false`. Files: `api/src/server.js`
- [x] 7. Add `closeServer()`: promisified `server.close()` plus `server.closeIdleConnections()`; resolve at once if `server` is null or not running. Files: `api/src/server.js`
- [x] 8. Rewrite `shutdown(signal)`:
  - Re-entry guard.
  - Log `shutdown started`.
  - 8 s `unref`'d force-exit timer (fatal log, exit 1).
  - Then, in order: `closeServer`, `sweeper.stop`, `publisher.close`, `rateLimit.close`, Prisma `$disconnect`. Each step gets its own try/catch that logs `{step, name, code}`.
  - Log `shutdown complete`; exit 0, or 1 if any step failed.

  Files: `api/src/server.js`
- [x] 9. Add `main().catch` that logs fatal `{name, code}` and exits 1. Files: `api/src/server.js`
