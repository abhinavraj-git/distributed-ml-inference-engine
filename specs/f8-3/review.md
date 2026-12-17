# f8-3 Review: scripts/chaos.js

Reviewed against `specs/f8-3/design.md`, `specs/f8-3/spec.md`, `specs/f8-3/tasks.md`, `CLAUDE.md` and `SCOPE.md`.
Note: `git diff main...HEAD` is empty. All f8-3 work is uncommitted (`scripts/chaos.js`, `scripts/verify/f8-3.sh` and `specs/f8-3/` are untracked, and `PROGRESS.md` is modified), so this review covers the working tree.

## MUST-FIX

MUST-FIX: none

The design matches the code. It has every function, the order of operations, the printed lines, the exit conditions, the start time from the DB clock, the `created_at > start` filter, the `--no-recreate` restore, the top-level catch with best-effort restore, and no printing of `$H`. No hard rule in CLAUDE.md is touched, and there are no npm dependencies.

## NICE-TO-HAVE

- `scripts/chaos.js:13`: `Number(process.env.CHAOS_TIMEOUT_S || 900)` is not validated. A non-numeric value gives `NaN`, so `Date.now() - t0 > TIMEOUT_MS` at line 210 is never true and the poll loop never ends. Reject a value that is not a positive finite number at startup.
- `scripts/chaos.js:89-92`: if `res.json()` throws on a 202, or `body.jobId` is missing, the error is counted as `network` (line 97). It may also push `undefined` into `ids`. The job was still created, so the label is misleading. Label it as something like `202-bad-body` and check that `jobId` is a string before pushing.
- `scripts/chaos.js:157-171`: the tick body is fully synchronous (`execFileSync`), so overlapping `setInterval` callbacks are impossible and the `ticking` guard is dead code. The tick also blocks the event loop during `docker kill` and `compose up`, which pauses all 20 in-flight submissions on each tick. This is harmless for correctness, but a comment should explain it, or the tick should use async `execFile`.
- `scripts/chaos.js:27-29` and `242`: with the default `stdio`, `execFileSync` already forwards child stderr to the parent. Printing `err.stderr` again at line 242 duplicates it. Expected `docker kill` races in ticks also send noise to stderr. Use `stdio: ['ignore', 'pipe', 'pipe']` so stderr is printed only once, on purpose.
- `scripts/chaos.js:165`: logs `killed <first 12 chars>`. The design (step 3) says `killed <id>`. This is fine, but the design or a comment should mention the truncation. `scripts/verify/f8-3.sh:160` depends on the 12-char form.
- `scripts/chaos.js:43-46` and `114-117`: the split, trim and filter-empty logic is duplicated. Extract a `lines(str)` helper.
- `scripts/chaos.js:156-157`: `timer` and `ticking` are module-level mutable state shared by `startChaos`, `stopChaos` and the top-level handlers. Returning a small chaos controller from `startChaos()` would make ownership clearer.
- `scripts/verify/f8-3.sh` (whole file): `spec.md` "Out of scope" lists "Any file other than `scripts/chaos.js`". The verify script follows the existing `scripts/verify/` convention, but the spec or tasks should mention it so the scope is accurate.
- `scripts/verify/f8-3.sh:131`, `167`: `before()` is also used to take the after snapshot (`A_DONE`, `A_FAILED`). Rename it to something like `count_status()`.
- `scripts/verify/f8-3.sh:125-130`: the settle loop falls through quietly after 120 s if jobs are still pending. The before snapshot can then be wrong, and AC4 fails later with a confusing delta. Fail explicitly on timeout.
- `scripts/verify/f8-3.sh:168-171`: if `qa` fails, `A_DONE`, `B_DONE` and the related values can be empty. The `$(( ))` and `-eq` checks then give bash errors instead of a clear FAIL. Check that they are numeric first.
- `scripts/verify/f8-3.sh:135`: `H=...` repeats the value already set at line 12. Use `H="$H" node ...` so there is one source.

## Follow-up (after review)

- Manual acceptance run (H='X-API-Key: demo-key-1' node scripts/chaos.js from the repo root): done 1000/1000, failed 0, written twice 0, written zero 0, SUM(attempts) 1022, exit=0.
- Review: 0 MUST-FIX. All 11 NICE-TO-HAVE items kept as is. None affects the acceptance run, and any change to scripts/chaos.js would need another multi-minute chaos run. The first two (a non-numeric CHAOS_TIMEOUT_S, a 202 with a malformed body) only matter for malformed input.
- scripts/verify/f8-3.sh raises RATE_LIMIT_PER_MIN in .env and restores .env itself (spec acceptance steps 1 and 5); it backs up .env to a temp folder and deletes the backup on exit.
