# f9-3 Review

Scope: `.github/workflows/deploy.yml`, `api/src/routes/health.js`, `README.md`, `api/tests/health.test.js`, `scripts/verify/f9-3.sh`, `PROGRESS.md`, `specs/f9-3/`. All changed files are within the spec's Files list or its stated exceptions. The changes do not touch SCOPE.md or the hard rules in CLAUDE.md.

The changes match design.md for the trigger, the `head_sha` handling, the permissions, concurrency, the `build-push` guard and steps, the build ARGs (the api has none, the worker has only `MODEL_NAME`), the image names and tags, the `deploy` job's secrets, env and script, the 30 x 10 s health gate, the `health.js` field position, and the README Rollback command.

## MUST-FIX

None.

## NICE-TO-HAVE

- `.github/workflows/deploy.yml:80`: the health-gate `curl -fsS` has no `--max-time` or `--connect-timeout`. A hung connection can stall one try for minutes, so the "about 5 minutes" gate is not a hard limit. Only the ssh-action's default `command_timeout` bounds it. Add `--max-time 10`.
- `.github/workflows/deploy.yml:79`: the loop variable `i` is never used. Use `for _ in $(seq 1 30)` or a counter, and print the try number to stderr so failed runs are easier to read.
- `.github/workflows/deploy.yml:80`: the gate passes on any 200 from `/health`. It does not prove that the new `TAG` is serving, because `deploy` is a constant `'f9-3'`, not the SHA. Consider also checking `docker compose ... ps` and the image tag, or comparing the `deploy` value, before `exit 0`.
- `.github/workflows/deploy.yml:44` and `:55`: every build moves `:latest`. Re-running an old Deploy run, which the README Rollback suggests, rebuilds that commit and points `:latest` back at it. This is harmless today because compose uses `${TAG}`, but the README should mention it.
- `api/src/routes/health.js:84`: `'f9-3'` is a magic string inside the handler. A module-level `const DEPLOY_MARKER = 'f9-3'` would name it and make the next change to it a single edit.
- `api/tests/health.test.js:3`: the comment line is 129 characters, over the Prettier `printWidth` of 100. Prettier does not wrap comments, so wrap this line by hand.
- `api/tests/health.test.js:280-309`: the new `describe('GET /health deploy field (f9-3)')` block mostly repeats assertions that the updated existing tests already make, such as the 503 body equality at 300-307. Its key-order check (283, 293) is the only new coverage. Keep that and drop the rest.
- `README.md:10`: `<previous-sha>` must be the full 40-character SHA because the images are tagged with `head_sha`. The prose says this, but an example such as `git log --format=%H -n 5 origin/main` would help.
- `scripts/verify/f9-3.sh:20`: the CLAUDE.md block overwrites `H` with the demo key. The script saves the caller's value in `ENV_H` first (line 17), which works but is easy to break. A comment at line 20 would help.
- `scripts/verify/f9-3.sh:263-264`: the `&& pass || [ ... ] || fail` chain is hard to read. An explicit `if` block would be clearer.
- `scripts/verify/f9-3.sh:173`: when ssh fails, the script prints ssh's stderr after filtering out only lines that contain `key`. Printing a fixed failure message would be safer.

## Follow-up (after review)

- Fixed: item 1. The health-gate `curl` in `.github/workflows/deploy.yml` now has `--max-time 10`.
- Kept as nice-to-have: items 2 to 11.
