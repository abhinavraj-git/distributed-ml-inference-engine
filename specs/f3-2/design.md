# f3-2 Design: GET /jobs/:id

## Context

f3-1 added `POST /jobs`. Clients need to look up a job's status and result by id. This feature adds `GET /jobs/:id` to the existing router, returning the roadmap's response shape. Unknown and malformed ids both return 404, and malformed ids never reach Prisma, so a bad id can never cause a 500. There is no ownership check yet; f7-1 adds it.

## Modules

| Module | Change |
|---|---|
| `api/src/routes/jobs.js` | **Edit.** Add `idSchema`, `toJobResponse`, `getJob`, and `router.get('/:id', getJob)`. |

Reused unchanged: `src/db.js` (the shared Prisma client, loaded lazily inside the handler as in `createJob`), `src/middleware/errors.js` (turns `err.status = 404` into `{error}`), and Zod v4, which is already a dependency.

## Functions (all in `jobs.js`)

- **`idSchema`**: `z.uuid()`. Prisma generates v4 UUIDs, so every real id passes.
- **`notFoundError()`**: returns `Error('Job not found')` with `status = 404`. Unknown and malformed ids get the same error and body, and the id is not echoed back.
- **`toJobResponse(job)`**: maps a row to
  `{ jobId: job.id, status, result: job.label === null ? null : { label, score }, attempts, createdAt, completedAt }`.
  Express serializes the dates as ISO strings, and `completedAt` is `null` until the job completes.
- **`getJob(req, res, next)`**: the async handler. Express 5 passes a rejected promise to `next`.

## Order of operations (`GET /jobs/:id`)

1. `idSchema.safeParse(req.params.id)`. If it fails, `return next(notFoundError())`. Prisma is not loaded or called.
2. `const prisma = require('../db')`.
3. `const job = await prisma.job.findUnique({ where: { id }, select: { id, status, label, score, attempts, createdAt, completedAt } })`. `text` and `apiKey` are not selected.
4. If `job` is `null`, `return next(notFoundError())`.
5. `res.status(200).json(toJobResponse(job))`.

## Error handling

| Case | Result |
|---|---|
| id is not a UUID (for example `not-a-real-id`) | 404 `{"error":"Job not found"}`. Prisma is never called, so there is no Postgres cast error and no 500. |
| Valid UUID with no matching row | 404 `{"error":"Job not found"}`. |
| `findUnique` throws (database down) | 500 through `errorHandler`, which returns the generic body. |
| Job not finished (`label` is NULL) | 200 with `result: null`. |

## How each acceptance criterion is met

1. **`post`, then `curl $API/jobs/$ID` gives `queued` and `result: null`:** the id passes `idSchema`, `findUnique` returns the new row with its default status `queued` and NULL label, and `toJobResponse` maps the NULL label to `result: null`. The dev stub in `app.js` still sets `req.apiKey`, but `getJob` ignores it.
2. **`curl -o /dev/null -w '%{http_code}' $API/jobs/not-a-real-id` prints 404:** step 1 fails, so the 404 is returned before Prisma is reached.

## Verification

**Run by /validate only. /tasks and /build must not run these commands, start the server, run curl, or write or run tests.**

- Run the spec's two acceptance commands against `docker compose` with the API running.
- Run `curl $API/jobs/00000000-0000-4000-8000-000000000000`. Expected: 404.
- /validate's test-writer writes the Jest + Supertest tests:
  - Mock `src/db` and check that a malformed id returns 404 without `findUnique` being called.
  - Mock `findUnique` to return null and check for 404.
  - Mock a `done` row and check the mapped shape, including `result: { label, score }`.
  - One real-database case: POST a job, then GET it, and check for `status: 'queued'` and `result: null`. It is skipped when `DATABASE_URL` is unset.
  - Make sure the existing suites still pass.
- After approval, write this design to `specs/f3-2/design.md`. No code is written in this step.
