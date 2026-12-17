# f7-1 Tasks

- [x] 1. Add the pure `parseApiKeys(raw)`. It returns `[]` for `undefined` or empty input; otherwise it splits on `,`, trims each entry and drops empty entries. Export it. (`api/src/config.js`)
- [x] 2. In `loadConfig`, after the `REQUIRED` check, compute `apiKeys = parseApiKeys(process.env.API_KEYS)`. If it is empty, call `logger.fatal('API_KEYS has no keys')` and `process.exit(1)`, never logging key values. Add `apiKeys` to the returned object. (`api/src/config.js`)
- [x] 3. Create `requireApiKey(req, res, next)`. (`api/src/middleware/apiKey.js`)
  - Reads `parseApiKeys(process.env.API_KEYS)` on each request.
  - Reads the key with `req.get('X-API-Key')`.
  - Missing or unknown key (plain `includes`): `next(err)` with message `'Invalid or missing API key'` and `status = 401`.
  - Otherwise sets `req.apiKey = key` and calls `next()`.
  - The key is never put in the message or the logs.
- [x] 4. Delete the `"dev"` stub comment and `app.use` completely, and mount `requireApiKey` on `/jobs` only: `app.use('/jobs', requireApiKey, require('./routes/jobs'))`. (`api/src/app.js`)
- [x] 5. In `getJob`, add `apiKey: true` to the `select`, and return `next(notFoundError())` when `job === null || job.apiKey !== req.apiKey`. `toJobResponse` stays unchanged. (`api/src/routes/jobs.js`)
- [x] 6. Check that `'dev'` and the stub no longer appear anywhere in `api/src`. (`api/src/`)
- [x] 7. Confirm `scripts/smoke.sh` already sends `$H` on both submit and status, and leave it unedited. (`scripts/smoke.sh`)
- [x] 8. Replace the f3-1 stub note with a note under f7-1 that the `"dev"` stub was removed. (`PROGRESS.md`)

Acceptance checks, starting services, and writing or running tests belong to `/validate` only.
