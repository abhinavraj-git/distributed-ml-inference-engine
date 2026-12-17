# f9-2 Review

Scope: `git diff main...HEAD` (no commits yet) plus uncommitted/untracked `deploy/Caddyfile`, `deploy/docker-compose.prod.yml`, `scripts/verify/f9-2.sh`, `PROGRESS.md`. Checked against `specs/f9-2/design.md`, `CLAUDE.md`, `SCOPE.md`.

`deploy/docker-compose.prod.yml` and `deploy/Caddyfile` match the design unit for unit: anchors, six services, images by `${TAG}`, no `build`, `restart: unless-stopped`, the stated memory caps, `replicas: 2`, `ports` only under `caddy`, literal `TEST_HOOKS: "0"`, three named volumes, every credential set through `${VAR:?...}`. Every env var the api and worker read (`DATABASE_URL`, `RABBITMQ_URL`, `REDIS_URL`, `API_KEYS`, `RATE_LIMIT_PER_MIN`, `MAX_QUEUE_DEPTH`, `MAX_ATTEMPTS`, `MODEL_NAME`, `TEST_HOOKS`) is set even though `env_file` is gone. No out-of-scope files changed.

## MUST-FIX

None.

## NICE-TO-HAVE

- `deploy/docker-compose.prod.yml:8`: The comment contains the word `TEST_HOOKS`. The design's check `grep -n 'TEST_HOOKS' deploy/docker-compose.prod.yml  # expect "0" only` therefore also prints this comment line. Drop the variable name from the comment, as was done for "ports", so the design's check output is exactly `18:  TEST_HOOKS: "0"`.
- `deploy/docker-compose.prod.yml:114`: `DOMAIN: ${DOMAIN}` without `:?` means Caddy only fails at runtime. Combined with `restart: unless-stopped` (line 120), Caddy will restart in a loop instead of failing at `config` time. The design accepts this so that AC2 passes locally. Consider having f9-3's deploy step check that `DOMAIN` is set before `up`.
- `deploy/docker-compose.prod.yml:16`: `MODEL_NAME` comes from `.env`, but the worker image bakes in one model and runs with `HF_HUB_OFFLINE=1` (`worker/Dockerfile:16-21`). If the VM's `.env` names a different model than the build arg, the worker fails at startup. Document that the two must match, or let the image's `ENV` win.
- `deploy/docker-compose.prod.yml:39,53,73,90,106,124`: The caps add up to 3464m (about 3.4 GB) with 2 workers, not the design's "about 3.3 GB". With `--scale worker=1` they still add up to about 2.5 GB, which is more than a 2 GB VM. Caps are not reservations, so this still runs, but the sizing note in design.md/spec.md is off.
- `scripts/verify/f9-2.sh:11-16`: The CLAUDE.md shell helpers (`q`, `post`, `hcode`, `jid`, `API`, `B`, ...) are defined but never used. `q` also targets the dev compose stack. This is dead code; remove it.
- `scripts/verify/f9-2.sh:164`: The password-literal heuristic drops every line that contains `${`. A literal secret on a line that also interpolates another variable would not be caught. The per-value check at lines 153-163 covers the real `.env` values, so this is minor. Tighten the regex or delete the heuristic.
- `scripts/verify/f9-2.sh:170`: The "real domain" regex only covers a fixed list of TLDs. Since line 169 already checks the Caddyfile byte for byte, this check adds nothing; remove it.
- `scripts/verify/f9-2.sh:171-176`: Only the `DOMAIN`-set path is validated. The design's error-handling claim (an unset `DOMAIN` makes Caddy fail loudly) is never checked. Add a `caddy validate` run with `DOMAIN` empty and expect it to fail.
- `scripts/verify/f9-2.sh:179`: `git status --porcelain | cut -c4-` produces `old -> new` for renames, which would be reported falsely as out of scope. Use `--porcelain=v1 -z` or `git ls-files --others --modified --exclude-standard`.
- `PROGRESS.md:26`: f9-2 is ticked before AC1 (Docker on the VM, which the user does by hand) has been checked. Tick it only after `/validate` passes with `VM_IP` set, not with `SKIP_SSH=1`.

## Follow-up (after review)

- Fixed: item 1.
- Kept as is: items 2 to 10.
  - Item 2 is a design decision, handled in F9.3.
  - Items 3 and 4 are VM `.env` and sizing notes for F9.3.
  - Items 5 to 9 are minor script cleanups.
  - Item 10 is satisfied now that validate passed with `VM_IP` set.
