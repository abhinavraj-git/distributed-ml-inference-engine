# f5-2 Review: Compose services and smoke test

Scope reviewed: `git diff main` (working tree; branch has no commits beyond `main`) for `docker-compose.yml`, `PROGRESS.md`, and untracked `scripts/smoke.sh`, `scripts/verify/f5-2.sh`, against `specs/f5-2/design.md`, `specs/f5-2/spec.md`, `CLAUDE.md` and `SCOPE.md`.

`docker-compose.yml` matches design Module 1: anchor, services, `depends_on`, `restart`, no worker `container_name`/`replicas`/`ports`, and no literal passwords. `scripts/smoke.sh` matches the design's Functions and Order of operations and is executable. No CLAUDE.md hard rule is affected: no schema, publish or ack code changed.

## MUST-FIX

None

## SHOULD-FIX

- `scripts/smoke.sh:52-62`: The 60 s deadline is checked only after `status` returns. Once the deadline passes, each remaining id still makes one `status` call of up to `--max-time 10` before it breaks. If the API hangs, the run can take about 60 s + 20 x 10 s instead of the "hard 60 s deadline" in design.md (Error handling). Check `SECONDS >= deadline` before calling `status`, at the top of the inner loop.
- `scripts/verify/f5-2.sh:130-139`: The verify script kills any `node` process listening on :3000, and uses `kill -9` if that fails. design.md (Error handling, Verification) makes this a manual precondition: `lsof -i :3000` and "stop the local API first". Report and fail instead of killing a process on the user's machine.
- `PROGRESS.md:16`: f5-2 is marked `[x]` before the acceptance criteria are validated and before the branch has any commit. Tick it only after `/validate` passes.
- `docker-compose.yml:3-4`: `POSTGRES_PASSWORD` and `RABBITMQ_DEFAULT_PASS` are placed raw into URLs. A password with `@`, `:`, `/`, `#` or `%` produces a broken `DATABASE_URL`/`RABBITMQ_URL` inside the containers. Add a comment, or a note in `.env.example`, saying these values must be URL-safe.
- `docker-compose.yml:57`: The API publishes `3000:3000` on all interfaces, while postgres, redis and rabbitmq bind `127.0.0.1`. On the EC2 host this exposes the API without going through Caddy. Consider `127.0.0.1:3000:3000` for consistency (the spec only says "publishes port 3000").
- `docker-compose.yml:68-77`: The worker does not wait for the API, which runs `prisma migrate deploy` at start (`api/Dockerfile` CMD). Against a fresh `pgdata` volume, a worker could receive a message before migrations finish. In practice this is safe, because only the API publishes and it publishes after migrating. A short comment would record that ordering assumption.
- `design.md:45` vs `scripts/smoke.sh:51`: design.md says that when the API is down, "polling runs until the deadline". With no ids, the poll loop is skipped and the script exits at once with `0/20 done`. The behavior is correct. Align the design wording.
- `scripts/verify/f5-2.sh:13-16`: `q`, `post` and `jid` are copied from CLAUDE.md but never used. Only `hcode` is used. Remove the unused helpers.

## Follow-up (after review)

Fixed:
- Item 1, the smoke deadline: `scripts/smoke.sh` now checks the deadline before each status call and caps curl `--max-time` at min(10, seconds left). Polling can never run past 60 s after it starts.
- Item 2, the port 3000 kill: `scripts/verify/f5-2.sh` never kills a process. If something other than the compose `api` is listening on :3000 before the stack starts, it prints a message and exits 1.
- `specs/f5-2/design.md` is updated to match both fixes (Functions, Order of operations step 3, Error handling).

Kept as is:
- Item 3: `PROGRESS.md` tick.
- Item 4: raw passwords in the URLs (no URL-safe note).
- Item 5: the API listening on all interfaces. The production compose in f9-2 publishes only Caddy.
- Item 6: no worker dependency on the API's migrations.
- Item 7: the design wording about the API being down.
- Item 8: unused CLAUDE.md helpers in `scripts/verify/f5-2.sh`.
