# f7-1 Design: API keys and job ownership

## Constraints

- There is no fallback to the stub, so auth can never quietly switch off. If there are no valid keys, every `/jobs` request fails with 401, and `loadConfig` refuses to start.
- A job owned by another key returns exactly the same 404 response as an unknown or malformed id. It uses the same `notFoundError()`, so status, body and log line all match.
- Only `/validate` runs the acceptance checks, starts services, and writes or runs tests. `/tasks` and `/build` must not.

## Modules

- `api/src/config.js` (edit): add `parseApiKeys` and validate `API_KEYS` in `loadConfig`.
- `api/src/middleware/apiKey.js` (create): `requireApiKey` middleware.
- `api/src/app.js` (edit): delete the stub and mount `requireApiKey` on `/jobs` only.
- `api/src/routes/jobs.js` (edit): ownership check in `getJob`.
- `scripts/smoke.sh`: **no edit**. It already sends `-H "$H"` on both submit and status calls (the `HDR` array).
- `PROGRESS.md` (edit): replace the f3-1 stub note with a note that f7-1 removed the stub.

## Functions

### config.js

- `parseApiKeys(raw) -> string[]`
  - Pure function. It returns `[]` when `raw` is `undefined` or empty.
  - Otherwise it splits `raw` on `,`, trims each entry and drops empty entries.
  - Example: `"a,,b, "` gives `["a", "b"]`.
- `loadConfig()`
  - After the existing `REQUIRED` check, compute `apiKeys = parseApiKeys(process.env.API_KEYS)`.
  - If `apiKeys.length === 0`, call `logger.fatal('API_KEYS has no keys')` and `process.exit(1)`. Never log key values.
  - Add `apiKeys` to the returned object.
- Export `parseApiKeys`.

### middleware/apiKey.js

- `requireApiKey(req, res, next)`
  1. `const keys = parseApiKeys(process.env.API_KEYS)`. It is read on each request, so it does not depend on load order with `loadConfig` and works with the `isolateModules` test harness. An empty list rejects everything, so it fails closed.
  2. `const key = req.get('X-API-Key')`.
  3. If `key` is missing or `!keys.includes(key)` (plain string equality), create `err = new Error('Invalid or missing API key')` with `err.status = 401` and return `next(err)`.
  4. Otherwise set `req.apiKey = key` and call `next()`.
- Missing and unknown keys share one message, and the key is never put in the message or the logs.

### app.js

- Delete the two stub lines (the comment and the `app.use` that sets `'dev'`).
- Change `app.use('/jobs', require('./routes/jobs'))` to `app.use('/jobs', requireApiKey, require('./routes/jobs'))`.
- `notFound` and `errorHandler` are unchanged. Paths outside `/jobs` (and a later `/health`) never reach the key check.

### routes/jobs.js

- In `getJob`, add `apiKey: true` to the `select`.
- Change the null check to `if (job === null || job.apiKey !== req.apiKey) return next(notFoundError());`.
- `toJobResponse` is unchanged, so `apiKey` is never returned.
- `createJob` is unchanged. It already stores `apiKey: req.apiKey`, which is now the real key.

## Order of operations

1. Startup: `server.js` calls `loadConfig()`. It exits with code 1 if `DATABASE_URL` or `RABBITMQ_URL` is missing, or if `API_KEYS` has no keys. Then the app loads.
2. Request to `/jobs*`: the logger, then `express.json`, then `requireApiKey` (401 or set `req.apiKey`), then the router.
3. `POST /jobs`: as today, with `apiKey` set to the caller's key.
4. `GET /jobs/:id`: validate the id, then `findUnique`, then 404 if the job is missing or `apiKey` differs, else 200.
5. Any other path: the logger, then `express.json`, then `notFound`, which returns 404. No key is needed.

## Error handling

- A 401 goes through the existing `errorHandler`, which sends `{"error":"Invalid or missing API key"}` as JSON with a warn-level log.
- Ownership mismatch, unknown id and malformed id all go through `notFoundError()`. They give the same 404 body (`{"error":"Job not found"}`), so there is no ownership oracle.
- Empty or all-blank `API_KEYS` is fatal at startup. It is also rejected at request time as a second safeguard.
- Malformed JSON on `/jobs` without a key: `express.json` runs first, so it returns 400. That is acceptable, because no job data is reached.
- Duplicate `X-API-Key` headers are joined by Node into `"a, b"`, which matches no key and returns 401.

## Note for /validate

The existing tests (`app.test.js`, `jobs.get.test.js`, the `jobs.*` suites and `config.test.js`) assume the stub and the old `loadConfig` return shape. They need `X-API-Key` and `API_KEYS` set. Updating them is `/validate`'s job. `.env` must contain `API_KEYS=demo-key-1,bench-key` (as `.env.example` does). Compose passes it to the API through `env_file: .env`.

## How each acceptance criterion is met

1. **`docker compose up -d --build --scale worker=3`:** the API starts because `.env` provides `API_KEYS` and `loadConfig` accepts it.
2. **POST without a key prints 401:** `req.get('X-API-Key')` is undefined, so `requireApiKey` returns a 401 JSON error.
3. **`hcode` with `demo-key-1` prints 202:** the key is in `API_KEYS`, `req.apiKey = 'demo-key-1'`, and `createJob` returns 202.
4. **GET of a `demo-key-1` job with `bench-key` prints 404:** `bench-key` passes auth, but `job.apiKey ('demo-key-1') !== 'bench-key'`, so `notFoundError()` returns 404.
5. **Smoke prints `20/20 done`:** `smoke.sh` sends `$H` on both POST and GET. The jobs belong to `demo-key-1` and are read back with the same key, so all 20 resolve to `done`.
