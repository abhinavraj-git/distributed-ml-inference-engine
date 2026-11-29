# f2-3 Queue publisher and topology

## Goal

Write `api/src/queue/publisher.js`: connect to RabbitMQ, declare the topology, and publish jobs with publisher confirms.

## Scope

- Add `amqplib` (current version) to `api/`. No other new dependencies.
- Use the installed amqplib version's docs for the promise API and confirm channels.
- Plain JavaScript, CommonJS.
- Topology, declared exactly so:
  - Durable classic queue `inference.jobs` with `x-dead-letter-exchange = jobs.dlx`.
  - Durable fanout exchange `jobs.dlx`.
  - Durable classic queue `inference.jobs.dlq` bound to `jobs.dlx`.
- `init()`:
  - Connects to `RABBITMQ_URL` with retry and capped exponential backoff.
  - Gives up after a fixed number of attempts by throwing.
  - Opens one confirm channel and declares the topology.
- `publish({jobId, text})`:
  - Sends JSON, `persistent: true`, header `x-attempt = 1`.
  - Resolves only after the broker confirms.
  - Rejects if the broker nacks or the channel is closed.
- `close()` closes the channel and the connection.
- Never log the connection URL or its password.
- Any test that needs RabbitMQ is skipped when `RABBITMQ_URL` is unset, like `api/tests/db.test.js`.

## Out of scope

- Quorum queues.
- A queue-depth function.
- Any library other than amqplib.

## Files

- `api/src/queue/publisher.js` (create)
- `api/package.json` (edit: add amqplib)
- `api/package-lock.json` (edit: add amqplib)

## Acceptance criteria

1. `(cd api && node --env-file=../.env -e "const p=require('./src/queue/publisher'); p.init().then(()=>p.close())")` exits with code 0.
2. `docker compose exec rabbitmq rabbitmqctl list_queues name durable arguments` shows `inference.jobs` and `inference.jobs.dlq` as durable, and `inference.jobs` with `x-dead-letter-exchange` `jobs.dlx`.
3. `docker compose exec rabbitmq rabbitmqctl list_exchanges name type` lists `jobs.dlx` as `fanout`.
4. After docker compose exec rabbitmq rabbitmqctl purge_queue inference.jobs, a script that calls `init()`, `publish({jobId: 'test', text: 'hi'})` and `close()` exits 0, and `list_queues` then shows 1 message in `inference.jobs`.
5. `docker compose exec rabbitmq rabbitmqctl purge_queue inference.jobs` then empties it.
