# f7-1 Review: API keys and job ownership

Scope reviewed: `git diff main` plus untracked `api/src/middleware/apiKey.js`, `api/tests/apiKey.test.js`, `specs/f7-1/*`, against `specs/f7-1/design.md`, `specs/f7-1/spec.md`, `CLAUDE.md`, `SCOPE.md`.

Key checks:
- No fallback to the `dev` stub: the stub is fully removed (`api/src/app.js:22`), and no `'dev'` remains in `api/src` or `scripts`. Pass.
- Another key's job gets the same 404 as an unknown id: `api/src/routes/jobs.js:93` uses the same `notFoundError()` for null, foreign and (at :75) malformed ids. Pass.
- Auth only on `/jobs`: `requireApiKey` is mounted only on `/jobs` (`api/src/app.js:22`). `notFound` stays unauthenticated. Pass.
- Empty `API_KEYS` is a startup error: `api/src/config.js` `loadConfig` exits 1, and the middleware also fails closed at request time. Pass.
- Keys never logged: the fatal message is static, the 401 message is static, and the request logger logs only method, url, status and ms. Pass.
- CLAUDE.md hard rules 1 to 4: unaffected (no schema change, create-then-publish order unchanged, no worker changes). Pass.

## MUST-FIX

(none)

## NICE-TO-HAVE

- `api/src/config.js:82`: `loadConfig()` returns `apiKeys`, but nothing reads it. `requireApiKey` re-parses `process.env.API_KEYS` on each request (`api/src/middleware/apiKey.js:6`). The design asks for this, but it leaves two sources of truth for the key list. Add a comment saying the returned `apiKeys` is only used for validation, or drop it from the return shape in a later feature.
- `api/src/middleware/apiKey.js:6`: `parseApiKeys` (split, trim, filter) runs on every `/jobs` request. The cost is negligible now. If f7-2 or f7-3 adds more per-request work, consider caching it keyed on the raw string.
- `api/tests/apiKey.test.js:165-168`: the "padded key is rejected" case works only because the unit test uses a fake `req`. Over real HTTP, Node trims leading and trailing whitespace from header values, so ` test-key-a` would be accepted. Rename the test, or add a note, so it does not suggest a guarantee that HTTP does not give.
- `api/tests/apiKey.test.js:91-129` and `api/tests/config.test.js:67-79`: the `loadConfig` `API_KEYS` tests are split across two files with their own env save/restore and exit-spy setup. Move the `loadConfig API_KEYS` block into `config.test.js` so each module is tested in one place.
- `api/tests/jobs.gaps.test.js:3-10` and `api/tests/jobs.get.test.js:3-10`: the same `KEY`, `API_KEYS` setup and `afterAll` restore block is copied in both files. A small shared test helper would remove the duplication.
- `api/tests/config.test.js:67`: the test title "returns config when both vars are set" is stale now that it needs three vars. Rename it, for example "returns config when all required vars are set".
- `api/tests/jobs.get.test.js:80`: the title says "no text/apiKey". `apiKey` is now selected but not returned, so the title could say "response omits text/apiKey" to avoid confusion with the select test at :71.

## Follow-up (after review)

### Fixed

- None.

### Kept as is

All seven NICE-TO-HAVE items are kept as is:

- `apiKeys` returned by `loadConfig` is unused.
- `parseApiKeys` runs on every request.
- The padded-key test only holds for the unit-test fake request.
- The `loadConfig` `API_KEYS` tests are split across two files.
- The `API_KEYS` setup is repeated in two test files.
- The stale `config.test.js` test title.
- The `jobs.get.test.js` test title.

### Tests

- API: 8 suites, 92 passed, 0 skipped, with `.env` loaded.
- Live checks:
  - No key gave `401`.
  - `demo-key-1` gave `202`.
  - `bench-key` asking for a `demo-key-1` job gave `404`, while `demo-key-1` got `200`.
  - `H='X-API-Key: demo-key-1' ./scripts/smoke.sh` printed `20/20 done`.

`api/tests/apiKey.test.js` and the updates to the older API tests were made by `/validate`, not `/build`.
