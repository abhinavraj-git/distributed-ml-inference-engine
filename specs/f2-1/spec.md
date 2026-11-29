# f2-1 Express API skeleton

## Goal

Create the Express API skeleton in plain JavaScript using CommonJS (`require`), with no TypeScript.

## Scope

- Node.js 24.
- Dependencies: `express` and `pino` only.
- Check the installed Express major version's docs for the 404 and error-handler syntax.
- `config.js` reads `DATABASE_URL` and `RABBITMQ_URL`. If any of them is missing, it logs which ones are missing and exits with code 1.
- `errors.js` has one error handler that logs the error and returns JSON `{error}`.
- `app.js` builds and exports the app without calling `listen`. It sets up:
  - a JSON body parser
  - request logging
  - a JSON 404 for unknown paths, sent through the error handler
- `server.js` imports the app and listens on port 3000.
- `package.json` has a `start` script.

## Out of scope

- TypeScript
- Any runtime dependencies besides `express` and `pino` (Jest and Supertest are added as devDependencies in /validate)
- Endpoints, database access, queue publishing, and anything else not listed under Scope

## Files

Create:

- `api/package.json`
- `api/src/app.js`
- `api/src/server.js`
- `api/src/config.js`
- `api/src/middleware/errors.js`

## Acceptance criteria

1. `(cd api && npm install)` succeeds.
2. `(cd api && env -u DATABASE_URL -u RABBITMQ_URL node src/server.js)` exits with code 1 and names both `DATABASE_URL` and `RABBITMQ_URL`.
3. `(cd api && DATABASE_URL=x RABBITMQ_URL=y node src/server.js)` logs a JSON line about port 3000.
4. While the server is running, `curl -s -i localhost:3000/nope` returns HTTP 404 with a JSON body.
