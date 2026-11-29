# f2-3 tasks

- [x] 1. Install amqplib (current version) in `api/` with `npm install amqplib`. Files: `api/package.json`, `api/package-lock.json`.
- [x] 2. Read the installed amqplib README and `lib/channel_model.js` for the promise API: `connect`, `createConfirmChannel`, `sendToQueue` with a confirm callback, and how pending confirms behave when the channel closes. Files: `api/node_modules/amqplib/` (read only).
- [x] 3. Create the module skeleton: require `amqplib` and `logger` from `./../config`; constants `JOBS_QUEUE`, `DLX`, `DLQ`, `MAX_ATTEMPTS`, `BASE_DELAY_MS`, `MAX_DELAY_MS`; module-level `connection`/`channel` set to `null`; export `{ init, publish, close }`. Files: `api/src/queue/publisher.js`.
- [x] 4. Add `sleep(ms)` and `connectWithRetry(url)`. Use capped exponential backoff, log only `{ attempt, maxAttempts, delayMs, code }`, and throw after `MAX_ATTEMPTS` with no URL in the message. Files: `api/src/queue/publisher.js`.
- [x] 5. Add `declareTopology(ch)`: the durable fanout exchange `jobs.dlx`, the durable classic queue `inference.jobs.dlq` bound to `jobs.dlx`, and the durable classic queue `inference.jobs` with `x-dead-letter-exchange = jobs.dlx`. No `x-queue-type`. Files: `api/src/queue/publisher.js`.
- [x] 6. Implement `init()`:
  1. Check `RABBITMQ_URL`.
  2. Connect, then attach connection `error`/`close` listeners right away.
  3. Call `createConfirmChannel()`, then attach channel `error`/`close` listeners right away.
  4. Call `declareTopology`.
  5. Log ready.
  6. On any failure after connect, close the channel and connection (ignoring close errors), set both to null, and rethrow.

  Files: `api/src/queue/publisher.js`.
- [x] 7. Implement `publish({ jobId, text })`:
  - Reject if `channel` is null.
  - Call `sendToQueue` with a JSON buffer and `persistent: true`, `contentType: 'application/json'`, `headers: { 'x-attempt': 1 }`.
  - Resolve on confirm and reject on nack or close.
  - Turn a synchronous throw into a rejection.

  Files: `api/src/queue/publisher.js`.
- [x] 8. Implement `close()`: close the channel, then the connection, each in try/catch, then set both to null. It must be safe to call more than once. Files: `api/src/queue/publisher.js`.
- [x] 9. Self-review against the spec. No URL or password in any log or error, no quorum queues, no queue-depth function, CommonJS only. Do not run the Verification commands, which belong to /validate only. Files: `api/src/queue/publisher.js`.
- [x] 10. Remove the placeholder `api/src/queue/.gitkeep`, which `publisher.js` replaces. Files: `api/src/queue/.gitkeep`
