# f3-1 Design: POST /jobs, write first, then publish

Constraints: insert before publish. A failed publish or `published_at` update returns 202 and leaves `published_at` NULL. Plain JavaScript CommonJS on Node.js 24, with no `.ts` file. Reuse the shared `PrismaClient` from `src/db.js` and the publisher module; do not create a second client or connection. `publisher.js` is unchanged.

## Modules

| Module | Change |
|---|---|
| `api/src/routes/jobs.js` | **New.** An Express `Router` with `POST /`, plus the Zod schema. |
| `api/src/app.js` | Replace the `// Routes are mounted here.` comment with the dev-stub middleware line and then `app.use('/jobs', require('./routes/jobs'))`. Both come before `notFound` and `errorHandler`. |
| `api/src/server.js` | Wrap startup in an `async main()` that runs `await publisher.init()` and then `app.listen(...)`. |
| `api/package.json` | Add `zod` (v4) under `dependencies` with `npm install zod`. This is a `/build` task. |
| `PROGRESS.md` | Under f3-1, note the temporary `req.apiKey = "dev"` stub in `app.js`, to be removed by f7-1. |

Reused unchanged: `src/db.js`, `src/queue/publisher.js` (`init`, `publish`), `src/middleware/errors.js`, `src/config.js` (`logger`).

**Loading the shared Prisma client:** `src/db.js` throws as soon as it is loaded if `DATABASE_URL` is unset, and `tests/app.test.js` loads `src/app.js` without it. So `jobs.js` calls `require('../db')` inside the handler, not at the top of the file. Node caches the module after the first call, so every request still uses the same client.

## Functions

- **`jobSchema`** (`jobs.js`): `z.object({ text: z.string().min(1).max(2000) })`.
- **`createJob(req, res, next)`** (`jobs.js`): the async handler for `POST /`. Express 5 passes a rejected promise to `next`.
- **`publishJob(prisma, job)`** (`jobs.js`, internal): runs `await publish({ jobId: job.id, text: job.text })`, then `await prisma.job.update({ where: { id: job.id }, data: { publishedAt: new Date() } })`. It never rethrows. Logging:
  - Publish fails: `logger.error({ jobId, stage: 'publish', name: err.name, code: err.code }, 'job publish failed')`. The update is skipped.
  - Update fails: `logger.error({ jobId, stage: 'update', name: err.name, code: err.code }, 'job publish failed')`.
  - Never logged: `err.message`, `err.stack`, the whole `err` object, or the URL.
- **Dev stub** (`app.js`): `app.use((req, res, next) => { req.apiKey = 'dev'; next(); });`
- **`main()`** (`server.js`): `await publisher.init()`, then `listen`. If `init` throws: `logger.fatal({ name: err.name, code: err.code }, 'publisher init failed')`, then `process.exit(1)`. The URL and `err.message` are never logged.

## Order of operations (`POST /jobs`)

1. `jobSchema.safeParse(req.body)`. If it fails, create an `Error` from the first issue's message, set `err.status = 400`, and `return next(err)`.
2. `const job = await prisma.job.create({ data: { text, apiKey: req.apiKey } })`. Status defaults to `queued`. If this throws, the error goes to the error handler and nothing is published.
3. `await publishJob(prisma, job)`: publish, then set `published_at`. Failures are logged and not rethrown.
4. `res.status(202).json({ jobId: job.id, status: 'queued' })`.

## Error handling

| Failure | Result |
|---|---|
| Body missing or not an object, `text` missing or not a string, empty, or over 2000 characters | 400 through `next(err)`. `errors.js` sends `{error}`. |
| Malformed JSON | `express.json()` produces a 400, which `errors.js` handles. |
| Insert throws | 500 through the error handler. Nothing is published. |
| Publish rejects (nack, channel closed) | Logged with `stage: 'publish'`. `published_at` stays NULL, and the response is 202. |
| `published_at` update throws | Logged with `stage: 'update'`. `published_at` stays NULL, and the response is 202. |
| `publisher.init()` throws at startup | Logged without the URL or message, then exit 1. `listen` is never called. |

`name` identifies Prisma errors (for example `PrismaClientKnownRequestError`). A nack and a closed channel both log `name: 'Error'`, so the logs cannot tell them apart. This is accepted, because `publisher.js` stays unchanged.

## How each acceptance criterion is met

1. **Purge, then `post` returns a jobId and `queued`:** order steps 2–4.
2. **`{"text":""}` → 400:** `.min(1)` fails, giving a 400 through `errors.js`. The dev stub means no `X-API-Key` header is needed.
3. **2001 characters → 400:** `.max(2000)` fails.
4. **`queued` and `t` in the database:** the insert uses the default status, and `publishedAt` is set after the publisher confirms.
5. **1 message in `inference.jobs`:** `publisher.publish` uses the confirm channel, and the message is persistent.
6. **Jest with `publish` mocked to reject:** `tests/jobs.gaps.test.js` loads `app` inside `jest.isolateModules`, with `jest.doMock` replacing `src/db` and the publisher. In the real-Postgres suite, `publish` is set to reject. Supertest sends `POST /jobs` and expects 202, and the test reads the row and expects `published_at` NULL. The tests read and delete rows through `pg` directly. Prisma reads inside Jest were checked on 2026-11-29 and work (`findUnique` with ASCII and unicode text). The route still inserts through the real Prisma client.
7. **Cleanup and skipping:** tests delete their rows by id. The real-RabbitMQ suite purges `inference.jobs` before and after, through an `amqplib` channel. Suites that need Postgres or RabbitMQ are skipped when `DATABASE_URL` or `RABBITMQ_URL` is unset. The mocked tests need neither service. `tests/server.test.js` covers `init` before `listen` and exit 1 on `init` failure, using mocks. `tests/app.test.js` still passes without `DATABASE_URL`.

## Execution boundaries

- `/build` runs `npm install zod`, which exits by itself.
- Starting the server, curl and `rabbitmqctl` are run by `/validate` only. No `/tasks` or `/build` step starts the server.
