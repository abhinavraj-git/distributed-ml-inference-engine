# f9-1 GET /health, lint/format config, CI workflow

## Goal

Add `GET /health`, set up lint and format checks for the API and the worker, and add a CI workflow.

## Scope

### GET /health

- No API key and no rate limit. Mount it before the API key middleware.
- Check Postgres, Redis and RabbitMQ. Use a cheap check for each (a ping or `SELECT 1`) with a short timeout.
- If all three answer, return 200 `{status: "ok", postgres, redis, rabbitmq}`.
- If any one fails, return 503 and mark the one that failed.

### Lint and format

- Add ESLint and Prettier to `api/` as dev dependencies. Follow the config docs for the installed ESLint version.
- Add lint scripts to `api/package.json`.
- Add Ruff config in `worker/`, following Ruff's docs. Ruff runs from `~/venvs/ie-model`.
- Fix only what ESLint, Prettier and Ruff flag.

### CI workflow (`.github/workflows/ci.yml`)

- Name it `CI`. Run on `pull_request` and `push`.
- Use the official checkout, setup-node and setup-python actions, at the major versions their READMEs name.
- Job env uses the `.env.example` values with localhost URLs. Never use real secrets.
- Node job:
  - Node 24.
  - `npm ci` in `api/`.
  - `prisma generate`, then `prisma migrate deploy`. Prisma 7 has no generate hook, and `prisma.config.js` needs `DATABASE_URL` even for generate.
  - ESLint, then Jest.
  - Postgres, Redis and RabbitMQ service containers on the compose images (`postgres:16`, `redis:7`, `rabbitmq:3-management`). Each has a health check so the steps wait for them.
- Python job:
  - Python 3.11.
  - Install `requirements.txt`, plus pytest and ruff. Install pytest and ruff in the workflow only; do not add them to `requirements.txt`.
  - Check that torch reports a `+cpu` build.
  - Apply the committed migrations in `api/prisma/migrations` so the `jobs` table exists before pytest.
  - Ruff, then pytest, with a Postgres service.
- No deploy steps.

### Cleanup

- Delete `api/tests/.gitkeep`. The folder already has tests.

## Out of scope

- Deploy steps.
- Adding pytest or ruff to `requirements.txt`.
- Lint fixes beyond what the tools flag.
- Any file not listed under Files (test files added by /validate's test-writer, PROGRESS.md and specs/f9-1/ are expected).

## Files

- `api/src/routes/health.js` (create)
- `api/src/app.js` (edit: mount `/health` before the API key middleware)
- ESLint and Prettier config in `api/` (create)
- `api/package.json` (edit: dev dependencies, lint scripts)
- Ruff config in `worker/` (create, per Ruff's docs)
- Files with lint errors to fix
- `.github/workflows/ci.yml` (create)
- `api/tests/.gitkeep` (delete)

## Acceptance criteria

1. Stop the compose `api` and `worker` containers. Start the API from `api/` with `node --env-file=../.env src/server.js`. Only `/validate` does this.
2. `curl -s -i http://localhost:3000/health` returns 200 with all three `ok`.
3. After `docker compose stop redis`, it returns 503 with `redis` marked. Then run `docker compose start redis`.
4. `(cd api && npx eslint . && npx prettier --check .)` passes.
5. `(cd worker && ~/venvs/ie-model/bin/ruff check .)` passes.
6. `gh run list --limit 3` shows the PR's CI run completed with success for both jobs.
