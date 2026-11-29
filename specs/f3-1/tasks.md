# f3-1 Tasks

- [x] 1. From `api/`, run `npm install zod`. Confirm that `zod` (v4) is listed under `dependencies`. Files: `api/package.json`, `api/package-lock.json`.
- [x] 2. Create `api/src/routes/jobs.js` with a `Router`, `jobSchema` (`z.object({ text: z.string().min(1).max(2000) })`) and `POST /` → `createJob`. If `safeParse` fails, create an `Error` from the first issue's message, set `status = 400` and pass it to `next(err)`. Files: `api/src/routes/jobs.js`.
- [x] 3. In `createJob`, call `require('../db')` inside the handler, not at the top of the file. Then `prisma.job.create({ data: { text, apiKey: req.apiKey } })`. If the insert throws, the error goes to the error handler. Files: `api/src/routes/jobs.js`.
- [x] 4. Add `publishJob(prisma, job)`. It calls `publish({ jobId, text })` and then sets `publishedAt` with `prisma.job.update`. On failure it logs `{ jobId, stage, name, code }` with `stage` set to `'publish'` or `'update'`, and never rethrows. Do not log `err.message`, the stack, the whole `err` object or the URL. Files: `api/src/routes/jobs.js`.
- [x] 5. Finish `createJob`: insert → `await publishJob` → `res.status(202).json({ jobId, status: 'queued' })`. Files: `api/src/routes/jobs.js`.
- [x] 6. In `app.js`, replace `// Routes are mounted here.` with the dev-stub line `req.apiKey = 'dev'`, then `app.use('/jobs', require('./routes/jobs'))`. Both go before `notFound` and `errorHandler`. Files: `api/src/app.js`.
- [x] 7. In `server.js`, wrap startup in `async main()`: `await publisher.init()`, then `app.listen`. If `init` throws, log `logger.fatal({ name, code }, 'publisher init failed')` without the URL or message, then `process.exit(1)`. Do not start the server. Files: `api/src/server.js`.
- [x] 10. Mark f3-1 in `PROGRESS.md` and note the temporary `req.apiKey = "dev"` stub in `app.js`, to be removed by f7-1. Files: `PROGRESS.md`.
