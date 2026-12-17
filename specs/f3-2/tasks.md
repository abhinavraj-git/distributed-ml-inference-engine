# f3-2 Tasks: GET /jobs/:id

/build must not start the server, run curl, or write or run tests. Verification is run by /validate only.

- [x] 1. Add `idSchema = z.uuid()` and `notFoundError()`, which returns `Error('Job not found')` with `status = 404`. Files: `api/src/routes/jobs.js`
- [x] 2. Add `toJobResponse(job)`, which returns `{ jobId, status, result: label === null ? null : { label, score }, attempts, createdAt, completedAt }`. Files: `api/src/routes/jobs.js`
- [x] 3. Add the async `getJob(req, res, next)`:
  - If `idSchema` fails, call `next(notFoundError())` before loading Prisma.
  - Otherwise `require('../db')` and call `findUnique` with a `select` of `id`, `status`, `label`, `score`, `attempts`, `createdAt` and `completedAt`.
  - If the row is `null`, call `next(notFoundError())`.
  - Otherwise respond `200` with `toJobResponse(job)`.

  Files: `api/src/routes/jobs.js`
- [x] 4. Register `router.get('/:id', getJob)` after `router.post('/', createJob)`. Files: `api/src/routes/jobs.js`
