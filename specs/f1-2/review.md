# f1-2 Review

Scope reviewed: untracked `docker-compose.yml`, `scripts/verify/f1-2.sh`, `specs/f1-2/*`, and the `PROGRESS.md` change. Nothing is committed on `feature/f1-2`, so `git diff main...HEAD` is empty. All files were reviewed from the working tree.

`docker-compose.yml` matches `design.md` exactly: images, `${VAR:?}` interpolation, localhost-only ports, named volumes, `hostname: rabbitmq`, healthcheck commands and timings. It has no `container_name`, `env_file`, `depends_on`, `api` or `worker`. It stays inside SCOPE.md and the CLAUDE.md locked stack.

## MUST-FIX

None.

## NICE-TO-HAVE

- `docker-compose.yml:42-44`: `rabbitmq-diagnostics` starts an Erlang VM on every call, which often takes 2-4s on its own. With `timeout: 5s`, a slow host can see intermittent timeouts after startup. Consider `timeout: 10s`. This would also need a matching change in `design.md`.
- `scripts/verify/f1-2.sh:12-14`: `post`, `hcode` and `jid` are copied from CLAUDE.md but never used. Only `q` is needed. These are dead code in this script.
- `scripts/verify/f1-2.sh:11`: `q` hardcodes `-U app -d inference` and does not read `POSTGRES_USER`/`POSTGRES_DB` from `.env`. It matches CLAUDE.md, but AC4 will give a misleading failure if `.env` uses other values. Consider a pre-check that `.env` values equal `app`/`inference`.
- `scripts/verify/f1-2.sh:23`: `envval` does not strip surrounding quotes or a trailing `\r`. A quoted or CRLF `.env` value gives the wrong credentials, and AC5 then fails with a false 401.
- `scripts/verify/f1-2.sh:33,35,74`: these lines use `\s` inside `grep -E`. That is a GNU extension and is not portable POSIX ERE. Use `[[:space:]]` instead. Line 35 also leaves the `.` in the image names unescaped, so it matches any character.
- `scripts/verify/f1-2.sh:4`: the script has `set -u` but no `pipefail`. At line 65, an `exec` failure shows up only as an empty-output mismatch, not as an error. This is acceptable given the FAIL pattern, but the cause gets hidden.
- `scripts/verify/f1-2.sh:47`: the script leaves the stack running and has no `trap`/teardown or documented cleanup. That is fine for dev use, but say so in the header comment.
- `scripts/verify/f1-2.sh:51-60`: the health wait is 120s. The worst case for rabbitmq from the compose timings is `start_period` 30s plus 10 retries x (5s interval + 5s timeout), which is about 130s. So the script can report AC1 FAIL before Docker marks the service `unhealthy`. Raise the wait to about 150s.
- `PROGRESS.md:4`: f1-2 is ticked as done before review and before commit. Tick it after the review passes and the work is merged.
