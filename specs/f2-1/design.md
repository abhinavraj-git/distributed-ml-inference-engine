# f2-1 Design: Express API skeleton

## Context

f2-1 creates the API skeleton: plain JavaScript, CommonJS, Node 24, runtime dependencies `express` and `pino` only. `api/` holds only `.gitkeep` placeholders today. The current Express on npm is 5.3.0 and pino is 10.4.0, so this design uses Express 5 syntax:
- **404:** a path-less `app.use(fn)` placed after all routes. Express 5's path-to-regexp v8 rejects a bare `'*'` path, so the catch-all has no path.
- **Error handler:** middleware with four arguments `(err, req, res, next)`, registered last.
- **Listen errors:** in Express 5, `app.listen(port, cb)` passes listen errors to `cb(err)`.

## Modules

| File | Responsibility |
|---|---|
| `api/package.json` | `"name": "api"`, `"private": true`, `"type": "commonjs"`, `"main": "src/server.js"`, `"engines": {"node": ">=24"}`, `"scripts": {"start": "node src/server.js"}`, `"dependencies": {"express": "^5.3.0", "pino": "^10.4.0"}`. Running `npm install` creates `package-lock.json` (it is committed). |
| `api/src/config.js` | Holds the shared pino `logger`, the `PORT = 3000` constant, and `loadConfig()`. |
| `api/src/middleware/errors.js` | `notFound` and `errorHandler`. |
| `api/src/app.js` | Builds and exports the Express app without calling `listen`. |
| `api/src/server.js` | The entry point: loads config, then listens. |

The logger goes in `config.js` because the file list is fixed. Putting it there avoids a separate `logger.js` and a circular require between `app.js` and `errors.js`.

## Functions

- **`config.js`**
  - `const logger = pino()` writes JSON lines to stdout.
  - `loadConfig()`:
    - Checks `['DATABASE_URL', 'RABBITMQ_URL']` and collects the names that are missing or empty in `process.env`.
    - If any are missing, it calls `logger.fatal({ missing }, 'Missing required env vars: DATABASE_URL, RABBITMQ_URL')` with the actual missing names in the message, then `process.exit(1)`.
    - Otherwise it returns `{ databaseUrl, rabbitmqUrl, port: PORT }`.
  - Exports `{ logger, loadConfig, PORT }`.
  - It reads nothing at require time, so `app.js` can be imported in tests without env vars.
- **`errors.js`**
  - `notFound(req, res, next)` creates `err = new Error(\`Not found: ${req.method} ${req.originalUrl}\`)`, sets `err.status = 404`, and calls `next(err)`. The 404 therefore goes through the error handler, as the spec requires.
  - `errorHandler(err, req, res, next)`:
    - If `res.headersSent`, it returns `next(err)`.
    - It takes `status = err.status || err.statusCode || 500`.
    - It logs with `logger.error({ err, status }, ...)` when the status is 500 or higher, and `logger.warn` otherwise.
    - It responds with `res.status(status).json({ error: status >= 500 ? 'Internal Server Error' : err.message })`.
  - Exports `{ notFound, errorHandler }`.
- **`app.js`** registers its middleware in this order:
  1. `express.json()`
  2. Request logger: records the start time and, on `res.on('finish')`, calls `logger.info({ method, url, status, ms }, 'request')`.
  3. Routes. There are none yet; later features add them here.
  4. `notFound`
  5. `errorHandler`

  It exports `app`.
- **`server.js`** calls `const config = loadConfig()`, then `require('./app')`, then `app.listen(config.port, (err) => ...)`:
  - On error: `logger.fatal({ err }, 'listen failed')` and `process.exit(1)`.
  - On success: `logger.info({ port }, 'API listening on port 3000')`.

## Order of operations

1. `server.js` runs `loadConfig()`, which exits early if env vars are missing.
2. `app` is built: JSON parser, then request logger, then routes, then 404, then error handler.
3. `listen(3000)` runs and logs the JSON "listening" line.
4. Each request passes through the parser and the logger, then a route or `notFound`, and ends in `errorHandler` if an error occurred.

## Error handling

- **Missing env vars:** one fatal JSON log line that names the missing vars, then exit 1.
- **Unknown path:** `notFound` passes a 404 error to `errorHandler`, which returns `404 {"error":"Not found: GET /nope"}`.
- **Malformed JSON body:** `express.json()` raises an error with `status` 400, and `errorHandler` returns `400 {"error": ...}`.
- **Thrown errors or rejected promises in handlers:** Express 5 forwards them to `errorHandler`, which returns `500 {"error":"Internal Server Error"}` and logs the full error.
- **Listen failure** (for example `EADDRINUSE`): a fatal log line, then exit 1.

## How each acceptance criterion is met

1. **`npm install` succeeds:** `package.json` lists only `express` and `pino`.
2. **The run without env vars exits naming both vars:** `loadConfig()` logs a JSON line whose `missing` field and message name `DATABASE_URL` and `RABBITMQ_URL`, then calls `process.exit(1)`.
3. **The run with `DATABASE_URL=x RABBITMQ_URL=y` logs a JSON line about port 3000:** the `listen` callback logs `{"level":30,...,"port":3000,"msg":"API listening on port 3000"}`.
4. **`curl -s -i localhost:3000/nope` returns 404 with a JSON body:** `notFound` hands off to `errorHandler`, which sends `HTTP/1.1 404` with `Content-Type: application/json` and `{"error":"Not found: GET /nope"}`.

## Verification

Run by /validate only. /tasks and /build must not run these commands.

```sh
(cd api && npm install)
(cd api && env -u DATABASE_URL -u RABBITMQ_URL node src/server.js); echo "exit=$?"   # names both vars, exit=1
(cd api && DATABASE_URL=x RABBITMQ_URL=y node src/server.js) &                       # JSON line with port 3000
curl -s -i localhost:3000/nope                                                       # HTTP 404 + JSON {error}
kill %1
```

After approval, this design is written to `specs/f2-1/design.md`. No code is written in this step.
