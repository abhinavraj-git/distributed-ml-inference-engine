# f4-3 Consume loop with ack

## Goal

Write the consume loop in `worker/worker.py`.

## Scope

- Add `pika` to `worker/requirements.txt`.
- Connect to RabbitMQ with retry and backoff:
  - At most 10 attempts.
  - The delay before retry `n` is `min(5000, 250 * 2**(n-1))` ms.
  - After the last attempt fails, raise.
  - Never log the connection URL.
- Declare the topology exactly as `api/src/queue/publisher.js` does:
  - Assert exchange `jobs.dlx` (fanout, durable).
  - Assert queue `inference.jobs.dlq` (durable), bound to `jobs.dlx` with an empty routing key.
  - Assert queue `inference.jobs` (durable) with the argument `x-dead-letter-exchange = jobs.dlx`.
  - No `x-queue-type`.
- `basic_qos(prefetch_count=1)`.
- Manual acks only; never `auto_ack`.
- Never `basic_nack` with `requeue=True`.
- Load the model once, before consuming.
- Per message: parse `{jobId, text}` → `claim` → `predict` → `complete` → ack. Ack only after `complete()` has committed.
- Startup runs under `if __name__ == "__main__":`, so tests can import the module without connecting or loading the model.

## Out of scope

- Retries and dead-letter handling (f6-2)
- Duplicate guards (f6-1)
- Batching (f10-1)
- Graceful shutdown (f8-2)

## Files

- `worker/worker.py` (create)
- `worker/requirements.txt` (edit: add pika)

## Acceptance criteria

Run by /validate only. Use the shell setup from `CLAUDE.md`, with `DATABASE_URL`, `RABBITMQ_URL` and `MODEL_NAME` exported in `~/venvs/ie-model` and the API running.

1. Purge `inference.jobs`.
2. Start the worker in the background with `(cd worker && python worker.py)`.
3. Post a job and read it back:
   ```sh
   R=$(post); echo "$R"; ID=$(echo "$R" | jid) && sleep 3 && curl -s $API/jobs/$ID
   ```
   - The job shows `done` with a label and a score.
4. Check the queue:
   ```sh
   docker compose exec rabbitmq rabbitmqctl list_queues name messages consumers
   ```
   - `inference.jobs` shows 0 messages and 1 consumer.
5. Stop the worker.
