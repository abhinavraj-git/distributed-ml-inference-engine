# f5-1 Review: Dockerfiles for API and worker

Reviewed: working-tree changes on `feature/f5-1` (`PROGRESS.md`, `api/Dockerfile`, `api/.dockerignore`, `worker/Dockerfile`, `worker/.dockerignore`, `scripts/verify/f5-1.sh`, `specs/f5-1/*`) against `specs/f5-1/spec.md`, `specs/f5-1/design.md`, `CLAUDE.md` and `SCOPE.md`.

Both Dockerfiles follow design.md step for step: same instructions, same order, dependency files before code, no `COPY . .`, no `ENV`/`ARG` with a URL or secret, inline placeholder `DATABASE_URL` only for `prisma generate`, `HF_HUB_OFFLINE=1` after the model bake, `tests/` never copied. The stack matches the locked stack, and nothing is outside SCOPE.md. The hard rules are not affected.

## MUST-FIX

None.

## NICE-TO-HAVE

- `api/Dockerfile:27`: The container runs as root. `node:24-slim` ships a `node` user. Add `chown`/`USER node` after `COPY src ./src`. This is not required by the spec. It is cheap hardening before f9 deploys to EC2.
- `worker/Dockerfile:25`: The container runs as root. Add a non-root user that owns `/app` (including `$HF_HOME`, which only needs read access at run time) and set `USER` before `CMD`.
- `api/Dockerfile:16`: Because the spec forbids `--omit=dev`, `jest` and `supertest` ship in the 1.14GB image along with the `prisma` CLI. A follow-up could move `prisma` into `dependencies` (or use a multi-stage build that keeps only the `prisma` CLI) so `--omit=dev` becomes possible. This would be a spec change, so leave it as is for f5-1.
- `api/Dockerfile:27`: `npx prisma migrate deploy` would try to download `prisma` from the registry if `node_modules/.bin/prisma` were ever missing. To make it fail closed with no network, call `./node_modules/.bin/prisma migrate deploy` (or `npx --no-install prisma ...`).
- `api/.dockerignore:1-4`, `worker/.dockerignore:1-4`: Docker matches these patterns from the context root only, so `.env` and `__pycache__` in subdirectories (for example `worker/tests/__pycache__`) are not excluded. Use `**/.env`, `**/__pycache__` and `.env.*`. Consider also adding `tests` and `.pytest_cache` to shrink the build context. Named-file COPYs keep this harmless today.
- `api/Dockerfile:1`, `worker/Dockerfile:1`: The base images use floating tags (`node:24-slim`, `python:3.11-slim`). Pin them by digest (or a patch tag) before f9 so CI and GHCR builds are reproducible.
- `worker/requirements.txt:1` (used by `worker/Dockerfile:12`): `--extra-index-url` lets pip resolve any package from either index, which carries a dependency-confusion risk. A tighter option is to install `torch` alone with `--index-url https://download.pytorch.org/whl/cpu` (the exact form of the official PyTorch command), then install the rest from PyPI. This is optional, because the design deliberately keeps the existing file and /validate's `+cpu` check covers the CUDA risk.
- `scripts/verify/f5-1.sh:207`, `:218-221`: The `cond && fail || pass` pattern works only because `fail`/`pass` always return 0. An explicit `if`/`else` (as used elsewhere in the script) would be more robust.
- `scripts/verify/f5-1.sh:10-15`: The CLAUDE.md shell helpers are defined but never used in this script. They are kept by convention, so no change is needed. A comment that they are unused here would help.

## Follow-up (after review)

Fixed:

- NICE-TO-HAVE 4 - `api/Dockerfile` CMD now runs `npx --no-install prisma migrate deploy && exec node src/server.js`, so a missing CLI fails instead of downloading from the registry.
- NICE-TO-HAVE 5 - `api/.dockerignore` and `worker/.dockerignore` now use `**/.env`, `.env.*`, `**/node_modules`, `**/__pycache__` and `**/.venv`, so they match in every directory, and also exclude `tests` and `.pytest_cache`.
- `specs/f5-1/design.md` - The API `CMD` step and the `.dockerignore` section now match these two changes.

Kept as is:

- NICE-TO-HAVE 1 and 2 - Non-root user in both images. Planned for f9.
- NICE-TO-HAVE 3 - Dev dependencies in the API image. The spec requires `npm ci` without `--omit=dev`.
- NICE-TO-HAVE 6 - Base image pinning. Planned for f9.
- NICE-TO-HAVE 7 - `--extra-index-url` in `worker/requirements.txt`. A deliberate design choice.
- NICE-TO-HAVE 8 and 9 - `scripts/verify/f5-1.sh` style.
