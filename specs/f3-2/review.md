# f3-2 Review: GET /jobs/:id

Scope reviewed: working-tree diff vs `main` (`api/src/routes/jobs.js`, `PROGRESS.md`, new `api/tests/jobs.get.test.js`) against `specs/f3-2/spec.md`, `specs/f3-2/design.md`, `CLAUDE.md`, `SCOPE.md`.

The implementation matches the design. It has `idSchema = z.uuid()`, `notFoundError()`, `toJobResponse()`, and `getJob()`, and registers `router.get('/:id', getJob)`. The order of operations is right: it validates the id, then lazily requires `../db`, then runs `findUnique` with a select list that excludes `text` and `apiKey`. A missing row returns 404, and a found row returns 200 with the mapped shape. Malformed ids never reach Prisma. Unknown and malformed ids get the same 404 body, and the id is not echoed back. Database errors go through `errorHandler` and return a generic 500. No hard rules are affected: no schema change, no publish, no ack. No new endpoint is added beyond the 3 in scope.

## MUST-FIX

(none)

## NICE-TO-HAVE

- `api/src/routes/jobs.js:81-89` and `api/src/routes/jobs.js:60-69`: The response fields are listed twice, once in the `select` object and once in `toJobResponse`. If someone adds a field to one and not the other, the response will silently get `undefined`. Consider putting the select in a constant (for example `JOB_RESPONSE_SELECT`) next to `toJobResponse` so the two stay together.
- `api/src/routes/jobs.js:78`: `createJob` explains why it uses a lazy `require('../db')` (`jobs.js:40`). This call has no such comment. Add a short note, or move the explanation to one shared place, so nobody "fixes" this into a top-level require.
- `api/src/routes/jobs.js:51`: `z.uuid()` in Zod v4 only accepts RFC 9562 variant/version UUIDs. That is fine for Prisma-generated v4 ids, as the design notes. But a row inserted out-of-band with a non-RFC id (for example all zeros except the version) would return 404 even though it exists. Consider `z.guid()` if ids may ever come from outside Prisma. Otherwise, add a comment saying this strictness is intended.
- `api/src/routes/jobs.js:64`: The `result` is built from `label === null` alone. If a row ever has a label but a NULL score, the response would be `{ label, score: null }`. That matches the design, but think about whether the worker (f4-2) will always write both together, and document that assumption.
- `api/tests/jobs.get.test.js:20-24, 152-155`: The logger-spy setup is copied from `jobs.gaps.test.js`. A small shared test helper (for example `tests/helpers/silenceLogger.js`) would remove the duplication. The real-DB suite also skips `logger.fatal`, unlike the mocked suite.

## Follow-up (after review)

- MUST-FIX: none.
- Fixed: none.
- Kept as is (all five NICE-TO-HAVE items): select list duplicated in toJobResponse (small file); missing comment on the lazy require; z.uuid() strictness (intended, ids are Prisma v4 UUIDs); result built from label alone (worker complete() writes label and score together); duplicated logger-spy test setup.
- Final tests: 7 suites, 60 of 60 tests passed; acceptance checks 1 and 2 passed.