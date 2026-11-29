# f2-1 Tasks

- [x] 1. Create `api/package.json` with these fields: `name` "api", `private` true, `type` "commonjs", `main` "src/server.js", `engines.node` ">=24", a `start` script `node src/server.js`, and dependencies `express` ^5.3.0 and `pino` ^10.4.0. Files: `api/package.json`
- [x] 2. Create `api/src/config.js`, exporting:
  - `logger`: a pino instance
  - `PORT`: 3000
  - `loadConfig()`: collects any of `DATABASE_URL` and `RABBITMQ_URL` that are missing or empty, logs one fatal line naming them and exits 1, and otherwise returns `{ databaseUrl, rabbitmqUrl, port }`

  Nothing is read at require time. Files: `api/src/config.js`
- [x] 3. Create `api/src/middleware/errors.js`, exporting:
  - `notFound`: builds an Error with `status` 404 and the message `Not found: METHOD url`, then calls `next(err)`
  - `errorHandler(err, req, res, next)`:
    - calls `next(err)` if headers are already sent
    - takes the status from `err.status`, then `err.statusCode`, then 500
    - logs with error level at 500 or higher and warn level below that
    - responds with `{ error }`, using "Internal Server Error" at 500 or higher

  Files: `api/src/middleware/errors.js`
- [x] 4. Create `api/src/app.js`. It builds the Express app with this middleware, in order:
  1. `express.json()`
  2. A request-logging middleware that logs `method`, `url`, `status` and `ms` on `res` `finish`
  3. A placeholder comment where routes will go
  4. `notFound`
  5. `errorHandler`

  It exports `app` and does not call `listen`. Files: `api/src/app.js`
- [x] 5. Create `api/src/server.js`. It calls `loadConfig()` first, then requires `./app` and calls `app.listen(config.port, (err) => ...)`. On error it logs a fatal line and exits 1. On success it logs `{ port }` with the message "API listening on port 3000". Files: `api/src/server.js`
- [x] 6. Remove the placeholder `api/src/middleware/.gitkeep`, which `errors.js` replaces. Files: `api/src/middleware/.gitkeep`
- [x] 7. Run `(cd api && npm install)`. It creates `api/node_modules` (git-ignored) and `api/package-lock.json` (committed). Do not start the server. Files: `api/package-lock.json`
