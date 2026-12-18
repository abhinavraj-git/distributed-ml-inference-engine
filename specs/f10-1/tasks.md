# f10-1 Tasks

Run by /validate only. /tasks and /build must not start the server, stop or start containers, run curl, or write or run tests.

- [x] 1. `worker/model.py`: in `predict`, call `pipe(texts, truncation=True, batch_size=len(texts))`. Change nothing else.
- [x] 2. `worker/db.py`: add `complete_batch(rows) -> set[str]`. With no rows, return an empty set without connecting. Otherwise use one connection, for each `(job_id, label, score)` run the same guarded UPDATE as the existing `complete()` in `worker/db.py`: same SET columns and values, with `WHERE id = %s AND status <> 'done' RETURNING id`, commit once, and return the ids that changed.
- [x] 3. `worker/worker.py`: add `import torch`, `IDLE_TIMEOUT_S = 1.0` and `read_config()`. `read_config()` returns `(torch_threads, max_batch_size, max_batch_wait_ms)` from `TORCH_THREADS` (default 1), `MAX_BATCH_SIZE` (default 16) and `MAX_BATCH_WAIT_MS` (default 50). It raises `RuntimeError` on a non-integer value, on threads or batch size below 1, or on a wait below 0.
- [x] 4. `worker/worker.py`: add `set_torch_threads(n)`, which calls `torch.set_num_threads(n)` and logs `torch threads: %d` with `torch.get_num_threads()`.
- [x] 5. `worker/worker.py`: add `next_message(ch, timeout_s)`, which returns `next(ch.consume(JOBS_QUEUE, auto_ack=False, inactivity_timeout=timeout_s))`.
- [x] 6. `worker/worker.py`: add `collect_batch(ch, max_size, max_wait_ms, clock=time.monotonic)`.
  - With no batch open, wait up to `IDLE_TIMEOUT_S`. If nothing arrives, return `[]`.
  - On the first message, set `deadline = clock() + max_wait_ms / 1000`.
  - Keep calling `next_message` with `max(0, deadline - clock())` until the batch holds `max_size` messages or the deadline passes.
  - Return the list of `(method, properties, body)`.
- [x] 7. `worker/worker.py`: move the validation code out of `handle_message` into `parse(ch, method, body)`. It returns `(job_id, text)`, or nacks with `requeue=False`, logs `malformed message` and returns `None`. `handle_message` calls `parse` and otherwise behaves exactly as before.
- [x] 8. `worker/worker.py`: add `process_batch(ch, deliveries)`.
  - Log `batch size=%d`. If there is one delivery, call `handle_message`.
  - Otherwise, for each delivery: `parse` it. If the job is not claimed, ack and log `duplicate_skipped`. If `maybe_fail` raises, send that message through `handle_failure`.
  - Then call `model.predict(texts)` once. Raise `ValueError` if the number of results doesn't match, then call `db.complete_batch(rows)`.
  - If anything in that try raises, call `handle_failure` for each claimed message and return.
  - After the commit, ack each message outside the try, logging `result_written` or `duplicate_skipped`.
- [x] 9. `worker/worker.py`: change `_on_signal` to only set `_stopping` and log `shutdown started`. Remove the `add_callback_threadsafe(stop_consuming)` call.
- [x] 10. `worker/worker.py`: rewrite `main()` in this order:
  1. Logging and the `RABBITMQ_URL` check.
  2. `read_config()`.
  3. `set_torch_threads()`.
  4. `model.load()`.
  5. Connect, `declare_topology`, then `basic_qos(prefetch_count=max_batch_size)`.
  6. Install the signal handlers and log `worker ready`.
  7. Loop `collect_batch`/`process_batch` until `_stopping`.
  8. Close the connection.
  9. Log `shutdown complete` (or the existing warning).

  Remove `basic_consume` and `start_consuming`, and update the module docstring.
- [x] 11. `PROGRESS.md`: under the f10-1 line, add a sub-bullet with the CPU, cores, RAM and Docker's CPU count and memory. Fill it using only `sysctl -n hw.ncpu`, `sysctl -n hw.memsize`, `sysctl -n machdep.cpu.brand_string` and `docker info --format '{{.NCPU}} {{.MemTotal}}'`. Run nothing else.
