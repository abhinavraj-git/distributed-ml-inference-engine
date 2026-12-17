# f8-1 Review: the sweeper

Scope reviewed: `api/src/jobs/sweeper.js` (new) and `api/src/server.js` (edit), checked against `specs/f8-1/design.md`, `specs/f8-1/spec.md`, `CLAUDE.md` and `SCOPE.md`.

Note: `git diff main...HEAD` is empty. The branch has no commits yet, and all f8-1 changes are uncommitted in the working tree. This review covers the working tree (`git diff` plus the untracked files).

## MUST-FIX

None.

The code matches the design on every point that matters. The `where` clause, `orderBy`, `take: BATCH_SIZE` and `select` are as specified. The `published_at` update runs only after the awaited broker confirm. `updateMany` has the `publishedAt: null` guard. A publish failure breaks the loop, and an update failure continues. The `running` guard prevents overlap, and `sweepOnce` never rejects. Errors log only `name`/`code`/`stage`. `start()` runs after `publisher.init()` and before `app.listen()`. `shutdown` awaits `stop()`, then logs, then exits 0. The code follows hard rules 1 to 4: no schema change, it only republishes existing rows, and it does no acking.

## SHOULD / NIT

- `api/src/jobs/sweeper.js:79-80`: `timer.unref()` is not in `design.md` (§Functions, `start()`). It is safe in production, because the HTTP server keeps the process alive. But it was added to fix a test-teardown problem, and that can hide a leaked timer in later tests. Either add it to `design.md` with the reason, or remove it and make sure every test that calls `start()` also calls `stop()` (in `afterEach`, including on failure paths).
- `api/src/jobs/sweeper.js:31-34`: When the select fails, the function returns 0 before reaching the `sweeper run complete` log at line 64. A `run`-stage failure (line 60-62) does reach that log. `design.md` §Functions step 3 says to log the count "on every run". Make both paths behave the same: either drop the early `return` so it falls through to line 64, or document that a failed select skips the completion log.
- `api/src/jobs/sweeper.js:39`: A publish whose confirm never arrives keeps `running` set forever. Every later tick then skips without logging (line 70), and `stop()` (line 88) blocks shutdown until Docker sends SIGKILL. Think about adding a timeout around the confirm, or at least a debug log when a tick is skipped. This can be deferred to f8-2.
- `api/src/jobs/sweeper.js:70`: A skipped tick leaves no trace. A `logger.debug` saying the tick was skipped because a run is in flight would make overlap visible during /validate.
- `api/src/jobs/sweeper.js:36-59`: The publish-then-update-with-error-logging sequence repeats `publishJob` in `api/src/routes/jobs.js:19-37`, with different control flow (break vs return) and a different update call (`updateMany` with the null guard vs `update`). The duplication is acceptable because the spec forbids changes outside the two files. Note it as a candidate for a shared helper later.
- `api/src/jobs/sweeper.js:43,56`: Both the publish and update failures use the message `'sweeper republish failed'`, and only `stage` tells them apart. That is consistent with `routes/jobs.js`, so no change is needed. Mentioned only for log searching.
- `api/src/server.js:8-15`: The signal handlers are registered at module load, before `publisher.init()`. A SIGTERM during connect retries now exits 0 instead of using the default signal exit. This is harmless and in line with the design ("keeps the current exit behaviour"). `shutdown` has no try/catch around `sweeper.stop()`, which is acceptable only because `stop()` cannot reject today. If f8-2 adds more steps there, wrap them.
- `api/src/server.js:14-15`: With `process.once`, a second Ctrl+C during a slow `stop()` falls back to the default handler and kills the process. That is reasonable, but f8-2 should keep this behaviour deliberately.

## Follow-up (after review)

### Fixed

- `design.md` now documents `timer.unref()` and the failed-select path.

### Kept as is, to revisit in f8-2

- A publish whose confirm never arrives keeps the `running` flag set and blocks shutdown.
- Signal handlers are registered at module load, and with `process.once` a second signal uses the default handler.

### Kept as is, nit

- A skipped tick leaves no log.
- The publish-then-update code repeats `publishJob` in `routes/jobs.js`.
- Publish and update failures share one message.

### Final results

- Sweeper tests: 25 passed.
- API Jest: 215 passed, 19 skipped.
- Worker pytest: 138 passed, 13 skipped.
- Acceptance, run by hand: the `sweep` row showed `pub = t` after 35 s and reached `done` after the workers returned. The api log showed `sweeper run complete` with `republished: 1`.
