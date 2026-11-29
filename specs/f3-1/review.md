# f3-1 Review

Scope reviewed: `git diff main` plus untracked `api/src/routes/jobs.js`, `api/tests/jobs.gaps.test.js`, `api/tests/server.test.js`, checked against `specs/f3-1/spec.md`, `specs/f3-1/design.md`, `CLAUDE.md`, `SCOPE.md`.

Summary: the production code (`jobs.js`, `app.js`, `server.js`, `package.json`, `PROGRESS.md`) matches the design. Insert happens before publish (hard rule 2). Publish and update failures are logged as `{jobId, stage, name, code}` only. `init` failure logs `{name, code}` and exits 1 before `listen`. No second Prisma client or AMQP connection. The only runtime dependency added is `zod` v4. The must-fix items are all missing tests that the spec's acceptance criteria and the design's test plan require.

## MUST-FIX

1. `api/tests/jobs.gaps.test.js:207-282` — Spec acceptance criterion 7 and design criterion 6 are not met. No test mocks `publish` to reject and then checks that the real DB row has `published_at` NULL. The real-Postgres suite only covers the update-failure path (line 271), where `publish` always resolves (line 231). The publish-reject test (line 148) uses a mocked `prisma`, so it never checks a row. Add a real-DB test where `publish` rejects and assert `published_at IS NULL` and `status = 'queued'`.
2. `api/tests/jobs.gaps.test.js` (whole file) — Spec acceptance criterion 8 and design criterion 7 are not met. No f3-1 test purges `inference.jobs` with an `amqplib` channel, and there is no `HAS_MQ` / `RABBITMQ_URL` skip. Every suite mocks the publisher, so nothing exercises the real publish path. Two options: (a) add a `HAS_MQ && HAS_DB` suite that calls `publisher.init()`, posts, asserts 1 message in `inference.jobs` and `published_at` set, then purges the queue and deletes the rows; or (b) record in `design.md` that criterion 8's purge and MQ skip are covered only by `/validate`.
3. `specs/f3-1/design.md` ("How each acceptance criterion is met", item 6) vs `api/tests/` — the design names `tests/jobs.test.js`, uses `jest.mock('../src/queue/publisher')`, and reads the row "through the shared client". None of these exist. The file is `jobs.gaps.test.js`, mocking uses `jest.doMock` inside `isolateModules`, and reads go through `pg` directly (line 204-206) because Prisma reads fail inside Jest with a utf-8 encoding error. Either add `tests/jobs.test.js` as designed, or update `design.md` to describe what was actually built and why `pg` is used. Right now, design and code disagree.
4. `specs/f3-1/tasks.md` — tasks 8 and 9 are missing (the list goes from 7 to 10). These were presumably the test tasks behind MUST-FIX 1–3. Restore them and complete them, or note why they were dropped.

## SHOULD

1. `api/src/routes/jobs.js:41-43` with `api/src/middleware/errors.js:17` — when the insert fails, the Prisma error goes to `errorHandler`, which logs the whole `err` (`message` and `stack`). Prisma connection errors (for example P1001 "Can't reach database server at host:port") put the DB host in the message. This does not break the f3-1 spec, whose no-URL rule covers publish/update/init, and `errors.js` is unchanged by design. But it goes against the project-wide "never log the URL or err.message" rule stated in `jobs.js:10-11`, `server.js:11` and `publisher.js:19`. Track this for a follow-up that sanitizes 5xx logging in `errors.js`.
2. `api/tests/jobs.gaps.test.js:204-206` — the Prisma-in-Jest utf-8 failure is only worked around, not explained. Record it in `PROGRESS.md` or a spec note so f3-2 (GET /jobs/:id, which reads through Prisma) does not hit it unprepared. Also confirm it is Jest-only: a Prisma read outside Jest should work, which `/validate` check 5 covers indirectly through `psql`.
3. `api/tests/jobs.gaps.test.js:218-235` — the real-DB suite mocks `../src/db` with a wrapper around `realPrisma`, so the route never loads the real shared module through its normal `require('../db')` path. That is acceptable for forcing update failures, but a test that checks the shared client is reused (that `require('../db')` returns the same instance across requests) would match the design's "Loading the shared Prisma client" note.
4. `specs/f3-1/spec.md` (acceptance criterion 2) — `ID=$(post | jid)` plus a separate "`post` returns status `queued`" sends two requests, so check 6 sees 2 messages instead of 1. Reword it as a single call, e.g. `R=$(post); echo "$R"; ID=$(echo "$R" | jid)`.

## NITS

1. `api/src/app.js:22` — the one-line dev-stub middleware is not Prettier-formatted (Prettier would break it across lines). It matches the design text exactly, so this is cosmetic only. Note that the repo has no `eslint.config.*` and no Prettier config, so `npx eslint` fails and `prettier --check` flags every file. The lint and format part of the locked stack is not wired up yet.
2. `api/src/server.js:25` — `main()` is called without a `.catch`. Every current path inside `main` is handled, but adding `main().catch(...)` with the same `{name, code}` logging would guard against future edits.
3. `api/src/routes/jobs.js:16,25` — both failure logs use the message `'job publish failed'`, even for `stage: 'update'`. This matches the design, but `'job publish bookkeeping failed'` or a per-stage message would be easier to grep for.
4. `api/src/routes/jobs.js:34` — `parsed.error.issues[0].message` gives Zod's default text (for example "Too small: expected string to have >=1 characters") with no field path. That is fine for now; consider adding the `path` so clients know which field failed.

## Follow-up (after review)

### Fixed

- MUST-FIX 1–3.
- SHOULD 4: spec check 2 is now one request.
- SHOULD 2: the utf-8 claim was not reproducible, and the text was corrected.

### Kept as is

- MUST-FIX 4: tasks 8 and 9 were removed on purpose before /build, because tests are written and run by /validate.
- SHOULD 1: sanitizing 5xx logging in `errors.js` is deferred to a later feature.
- SHOULD 3.
- NIT 1: lint and format config arrive in f9-1.
- NIT 2: `main().catch`, revisit in f8-2 (graceful shutdown).
- NITs 3 and 4.

### Final test counts

- With `.env`: 50/50 passed.
- Without `.env`: 34 passed, 16 skipped.
