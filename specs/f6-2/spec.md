# f6-2 Failure test hook, retries and dead-letter queue

## Goal

Add the fault-injection hook, retries and the dead-letter path.

## Scope

- `maybe_fail(text)` raises `RuntimeError` only when `TEST_HOOKS == "1"` and `text == "__FAIL__"`.
- Call `maybe_fail` once per message, before predict.
- Add `TEST_HOOKS=0` to `.env.example`.
- On failure, read the attempt from the `x-attempt` header (default 1).
- A small pure function decides retry or dead-letter.
- `MAX_ATTEMPTS` comes from the environment (roadmap value 3).
- Below `MAX_ATTEMPTS`: republish the same body, persistent, with `x-attempt` + 1, then ack the original.
- At `MAX_ATTEMPTS`: `mark_failed(job_id, error)` sets status `failed` and `error`, and never changes a `done` row; then `basic_nack` with `requeue=False`.

## Out of scope

- `requeue=True`, anywhere.
- Publishing to the DLQ directly.

## Files

- `worker/worker.py` (edit)
- `worker/db.py` (edit)
- `.env.example` (edit)

## Acceptance criteria

1. `(cd worker && TEST_HOOKS=1 ~/venvs/ie-model/bin/python -c "import worker; worker.maybe_fail('__FAIL__')")` raises `RuntimeError`.
2. Without `TEST_HOOKS`, the same command prints nothing and connects to nothing.
3. With `TEST_HOOKS=1` in `.env`:
   - `docker compose up -d --build --scale worker=3`
   - `curl -s -H "$CT" -H "$H" -d '{"text":"__FAIL__"}' $API/jobs`
   - `sleep 5`
   - `q "SELECT status, attempts, error FROM jobs WHERE text='__FAIL__';"` shows `failed`, `3` and the error.
   - `rabbitmqctl list_queues name messages` shows 1 message in `inference.jobs.dlq`.
4. Set `TEST_HOOKS` back to `0`.
