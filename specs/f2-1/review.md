# f2-1 Review: Express API skeleton

Scope reviewed: the branch `feature/f2-1` compared with `main`, plus the uncommitted and untracked files under `api/` and `specs/f2-1/`. The files were checked against `specs/f2-1/design.md`, `specs/f2-1/spec.md`, `CLAUDE.md` and `SCOPE.md`.

Note: `git diff main...HEAD` is empty. None of the f2-1 work is committed yet. Everything below comes from the working tree.

## MUST-FIX

None.

All five modules match the design:
- the module split and file list
- the order of middleware
- the Express 5 catch-all with no path, and the 4-argument error handler
- `listen(port, cb(err))`, which is valid for the installed express 5.3.0
- reading nothing from the environment at require time
- the missing-env message that names only the vars actually missing
- only `express` and `pino` as runtime dependencies

The hard rules in CLAUDE.md (Prisma, publishing, ack, requeue) do not apply to this feature yet.

## Suggestions

- `api/src/middleware/errors.js:14`: `status` is used without checking it. If an error carries a non-numeric or out-of-range `status`, such as `'abc'`, `200` or `1000`, `res.status(status)` throws a RangeError inside the error handler. It could also send a success code with an `{error}` body. Consider falling back to 500 unless the value is an integer from 400 to 599.
- `api/src/middleware/errors.js:20`: every status below 500 returns `err.message` to the client. Today that is fine, because body-parser and `notFound` messages are safe to show. Later features will throw 4xx errors from Prisma and amqplib, and their messages could leak internal details. Consider showing the message only when `err.expose !== false`, following the http-errors convention, or document that 4xx messages are public.
- `api/src/middleware/errors.js:18`: the warn line uses `err.message` as the log message. The 500 branch on line 16 uses a fixed `'request failed'`. A constant message for both levels would make the logs easier to filter. `err` already carries the message.
- `api/src/app.js:9-19`: the request-logging middleware is written inline in `app.js`. It works under the fixed file list, but moving it to `api/src/middleware/requestLogger.js` in a later feature would keep `app.js` limited to wiring and would let the middleware be tested on its own.
- `api/src/app.js:14`: `url: req.originalUrl` logs the full query string. That is harmless now. Once API keys or tokens might appear in query strings, consider logging `req.path` or removing sensitive parameters.
- `api/package.json:3,12,18-21`: `version`, the `test` script and the `jest`/`supertest` devDependencies are not listed in the design's `package.json` field list. The spec allows the devDependencies, because /validate adds them. Consider updating `design.md` so it matches the file.
- `PROGRESS.md:6`: f2-1 is marked `[x]` before the work is committed or the review is done. Consider ticking it only after the branch is committed and merged.
- `api/tests/app.test.js:38-46`: the malformed-JSON test sends its request to `/jobs`. That works only because no route exists yet, so the parser fails first. Once f3-1 adds `POST /jobs` with API-key middleware in front of the parser, this test may start returning 401 instead of 400. Consider using a neutral path such as `/__parse`.
