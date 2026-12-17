# f9-1 review

Scope: `git diff main` plus untracked files, checked against `specs/f9-1/spec.md`, `specs/f9-1/design.md`, `CLAUDE.md` and `SCOPE.md`.

Hard rules: the diff does not touch the schema, the publish order, ack timing or requeue. Rules 1–4 still hold.
Scope: no new services. `/health` is the planned health gate for f9-3, as the design states.

## MUST-FIX

(none)

## SHOULD / NIT

- `api/src/routes/health.js:10-21`: `getRedis()` repeats `getClient()` from `api/src/middleware/rateLimit.js:13-24` (same options, same no-op `'error'` listener). The design asks for a separate client, so this is acceptable. A shared `createRedisClient()` factory would keep the options in one place.
- `api/src/routes/health.js:51` / `api/src/queue/publisher.js:190-193`: when RabbitMQ is down, each `/health` call logs two warnings. One is `depth()`'s `'queue depth unavailable, allowing request'`, which is wrong here because `/health` allows nothing. The other is `'health check failed'`. This is fine for now because the design says not to change `publisher.js`. Keep it in mind if deploy probes make the logs noisy.
- `api/src/routes/health.js:51`: `depth()` caches its result for 1 s, so `rabbitmq: 'ok'` can be up to about 1 s stale. The design accepts this. A short comment at the call site would help.
- `api/src/routes/health.js:60`: `Promise.resolve().then(fn)` differs from the design's `withTimeout(fn(), …)`. It is better, because it also turns a synchronous throw into `'error'` (tested at `api/tests/health.test.js:147`). No change needed. Optionally, note it in design.md.
- `api/src/server.js:41`: the shutdown list does not close the health Redis client (`router.close()`). This matches the design, because `server.js` is outside the file list and `process.exit` ends the client. Add it when `server.js` is next edited, so shutdown is symmetric.
- `.github/workflows/ci.yml:58,59,94,95`: the actions use `@v7`, but the design says "currently v6". The notes say the READMEs were checked and name v7, so this matches the spec rule. Update design.md so the two agree.
- `.github/workflows/ci.yml:29,88`: `pg_isready` adds `-h 127.0.0.1`, which the design's command does not have. It is harmless and arguably better, because it checks TCP rather than the socket. Optionally, note it in design.md.
- `.github/workflows/ci.yml:68`: CI runs ESLint but not `prettier --check` (`npm run format:check`). The spec lists only ESLint, so this is not a defect. Without it, formatting drift can come back unnoticed. Consider adding it in a later feature.
- `.github/workflows/ci.yml:1-8`: there is no `permissions: contents: read` and no `concurrency` group. `on: [pull_request, push]` runs twice on every PR branch push, which the spec requires. Least-privilege `permissions` is a cheap hardening step.
- `api/tests/health.test.js:188-189,208`: the wall-clock bounds (`>= 900`, `< 2000` ms) could be flaky on a slow shared CI runner. If CI flakes, consider fake timers or a wider upper bound.
- `api/tests/apiKey.test.js:193`: replacing `/health` with `/nope/deeper` is correct, because `/health` is now a real route. The test still covers a nested unknown path.
- `api/tests/publisher.test.js:62`: removing the unused `let ch;` is an ESLint `no-unused-vars` fix and is in scope.
- Prettier-only reformatting in `api/src/queue/publisher.js` and the test files is expected under the spec. No logic changed.
- Acceptance criterion 6 (`gh run list` showing both CI jobs green) cannot be confirmed from the diff. Confirm it after the PR is opened. In particular, confirm that the `+cpu` torch check passes with the `--extra-index-url` in `worker/requirements.txt`.

## Follow-up (after review)

- There are no MUST-FIX items.
- All SHOULD/NIT items stay as they are. These three are noted for later:
  - Add a shared Redis client factory, so `rateLimit.js` and `routes/health.js` share one set of options.
  - Close the health Redis client in the `server.js` shutdown, the next time `server.js` is edited.
  - Add `prettier --check` and a `permissions` block to `ci.yml`.
- The timing tests in `api/tests/health.test.js` may need a wider upper bound if CI is flaky.
