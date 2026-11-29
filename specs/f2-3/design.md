# f2-3 design: queue publisher and topology

## Context
f3-1 (POST /jobs) needs a publisher that is ready at startup and resolves only after the broker has the message. This feature adds that module and the RabbitMQ topology the worker (f4-3) and the DLQ (f6-2) depend on. The latest amqplib on npm is 2.4.2. Install it, then check the promise API (`amqplib` → `connect`, `createConfirmChannel`) against its README and `lib/channel_model.js` in `api/node_modules/amqplib` before writing code.

## Modules
- `api/src/queue/publisher.js` (new, CommonJS). Its state lives at module level: `connection` and `channel`, both `null` at first. It exports `{ init, publish, close }` and nothing else (no queue-depth function).
- Its only dependencies are `amqplib` and `logger` from `api/src/config.js`. It does not call `loadConfig()`, because that calls `process.exit`. It reads `process.env.RABBITMQ_URL` directly.
- `api/package.json` / `package-lock.json`: run `npm install amqplib` in `api/`, which saves `^2.4.2`.

## Constants
- `JOBS_QUEUE = 'inference.jobs'`, `DLX = 'jobs.dlx'`, `DLQ = 'inference.jobs.dlq'`
- `MAX_ATTEMPTS = 10`, `BASE_DELAY_MS = 250`, `MAX_DELAY_MS = 5000`
- The delay before retry n is `min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (n - 1))`.

## Functions
- `sleep(ms)` is a private helper that wraps `setTimeout` in a promise.
- `connectWithRetry(url)` (private):
  - Loops for attempt = 1..MAX_ATTEMPTS and calls `await amqp.connect(url)`.
  - On failure it logs `warn` with `{ attempt, maxAttempts, delayMs, code: err.code }` only. It never logs the URL or `err.message`.
  - After the last attempt it throws `Error('RabbitMQ connection failed after 10 attempts')`, with no URL in the message.
- `declareTopology(ch)` (private):
  - `assertExchange(DLX, 'fanout', { durable: true })`
  - `assertQueue(DLQ, { durable: true })`
  - `bindQueue(DLQ, DLX, '')`
  - `assertQueue(JOBS_QUEUE, { durable: true, arguments: { 'x-dead-letter-exchange': DLX } })`
  - It sets no `x-queue-type`, so both queues stay classic.
- `init()`:
  1. Throws `Error('RABBITMQ_URL is not set')` if the variable is unset.
  2. Connects with `connectWithRetry`, then immediately attaches `error`/`close` listeners to the connection. They log a short message and set `connection = null` and `channel = null`.
  3. Opens one channel with `createConfirmChannel()`, then immediately attaches `error`/`close` listeners to the channel, before `declareTopology`. They log a short message and set `channel = null`. A `PRECONDITION_FAILED` channel error therefore can never be an unhandled `'error'` event.
  4. Calls `declareTopology`.
  5. Logs `info` "RabbitMQ publisher ready".
  6. If any step after connect fails (steps 3–4), it closes the channel and then the connection, ignoring close errors, sets both to `null` and rethrows the original error. A failed `init()` leaves no open handles.
- `publish({ jobId, text })` returns a Promise:
  - It rejects immediately with `Error('channel is closed')` if `channel` is null.
  - Otherwise it calls `channel.sendToQueue(JOBS_QUEUE, Buffer.from(JSON.stringify({ jobId, text })), { persistent: true, contentType: 'application/json', headers: { 'x-attempt': 1 } }, cb)`.
  - The callback resolves on `err == null` and rejects on a nack (`err` set).
  - amqplib calls pending confirm callbacks with an error when the channel closes, so a close rejects them too. Confirm this in the installed source.
  - A synchronous throw from `sendToQueue` (closed channel) is caught and turned into a rejection.
- `close()`:
  - Closes the channel if it is open, then the connection, each inside try/catch.
  - Sets both to `null`. It can be called more than once safely.

## Order of operations
`init`: env check → connect (with retry) → connection listeners → confirm channel → channel listeners → exchange `jobs.dlx` → DLQ → bind → `inference.jobs` → ready. On a failure after connect: close the channel and connection, then rethrow. The DLX is declared first so the jobs queue's DLX argument refers to an exchange that already exists.

## Error handling
- Connect failures are retried with capped exponential backoff, and the module throws after 10 attempts.
- Topology declare errors are not retried. They reject `init()`, for example a `PRECONDITION_FAILED` when an existing queue has different arguments. The listeners already attached handle the channel `'error'` event, and `init()` closes the channel and connection before rethrowing.
- A nack, a closed channel, or a channel closing while a publish is pending rejects `publish`.
- Logs never contain the URL or the password. They carry only `err.code`, attempt numbers and fixed messages.

## Tests (convention for the test-writer)
- `api/tests/publisher.test.js` uses `const HAS_MQ = Boolean(process.env.RABBITMQ_URL)` with a skipping `describe` wrapper, as in `api/tests/db.test.js`.
- The unit test without RabbitMQ: `init()` rejects with "RABBITMQ_URL is not set".

## Acceptance criteria
1. `init().then(close)` connects, declares the topology and closes cleanly. No handles stay open, so the process exits 0.
2. `list_queues name durable arguments` shows both queues as `true`, and `inference.jobs` with `x-dead-letter-exchange: jobs.dlx`, as declared in `declareTopology`.
3. `list_exchanges name type` shows `jobs.dlx fanout`, from `assertExchange(DLX, 'fanout')`.
4. After a purge, `init → publish({jobId:'test',text:'hi'}) → close` exits 0 only after the confirm, and `list_queues` shows 1 message because the message is persistent in a durable queue with no consumers.
5. `purge_queue inference.jobs` empties it. That is broker behaviour, and the queue is classic and non-exclusive.

## Verification
Run by /validate only. /tasks and /build must not run these commands.

Run the acceptance commands from the spec with `docker compose up -d rabbitmq`. Then run `cd api && npx jest`, once with the env unset and once with `set -a; . ../.env; set +a`.

## On approval
Write this design to `specs/f2-3/design.md`. Write no code.
