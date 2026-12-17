# f9-1 GET /health, lint/format config, CI workflow: design

## Context

The API has no health endpoint, the repo has no lint or format tooling, and `.github/workflows/` is empty. f9-3 needs a health gate for deploys, and every PR needs CI. This feature adds a public, cheap `GET /health`, ESLint and Prettier for `api/`, Ruff for `worker/`, and `.github/workflows/ci.yml`.

## Constraints

- `/health` is public and cheap: no API key, no rate limit, one ping or `SELECT 1` per dependency, each with a short timeout.
- CI uses the same images (`postgres:16`, `redis:7`, `rabbitmq:3-management`) and the same credentials as compose, taken from `.env.example` (`app` / `change-me` / `inference`), with localhost URLs. No real secrets.
- `/build` installs the tools, because these commands exit by themselves: `npm install -D …` in `api/` and `~/venvs/ie-model/bin/pip install ruff`. `/build` also runs `npx eslint .`, `npx prettier --check .` / `--write .` and `ruff check .` to find and fix the lines they flag. It fixes only those lines.
- `/tasks` and `/build` must not start the server, stop or start containers, run curl, or write or run tests.
- `/validate`'s test-writer writes the tests, including the Supertest cases for `/health`: 200 when everything is healthy, and 503 with one dependency down.

## Modules

| File | Change |
|---|---|
| `api/src/routes/health.js` | New Express router: `GET /` runs three checks in parallel and returns 200 or 503. |
| `api/src/app.js` | Add `app.use('/health', require('./routes/health'))` after the request logger and **before** the `/jobs` line (which carries `requireApiKey` and `rateLimit`). |
| `api/eslint.config.js` | New flat config (CommonJS), written to match the config docs for the installed ESLint major version. |
| `api/.prettierrc.json`, `api/.prettierignore` | New Prettier config and ignore list. |
| `api/package.json` (+ lockfile) | Dev dependencies `eslint`, `@eslint/js`, `globals`, `prettier`. Scripts `lint`, `format`, `format:check`. |
| `worker/ruff.toml` | New Ruff config, written per Ruff's docs. |
| Files Ruff, ESLint or Prettier flag | Only the flagged lines change. |
| `.github/workflows/ci.yml` | New workflow, `name: CI`, with two jobs: `api` and `worker`. |
| `api/tests/.gitkeep` | Delete. |

## Functions

### api/src/routes/health.js
- `CHECK_TIMEOUT_MS = 1000`.
- `withTimeout(promise, ms)`: races `promise` against a timer that rejects with `name: 'TimeoutError'`. It clears the timer in `finally` and attaches `promise.catch(() => {})` so a late rejection is never unhandled. (This is the same pattern as `fetchDepth` in `api/src/queue/publisher.js`.)
- `checkPostgres()`: `require('../db')` lazily, inside the function, because `src/db.js` throws on load without `DATABASE_URL`. Then ``await prisma.$queryRaw`SELECT 1` ``.
- `checkRedis()`: a module-private, lazily created ioredis client with the same options as `rateLimit.js` (`maxRetriesPerRequest: 1`, `commandTimeout: 1000`, `connectTimeout: 2000`) and a no-op `'error'` listener. The check is `await client.ping()` and must return `'PONG'`.
- `checkRabbit()`: `await publisher.depth()` from `api/src/queue/publisher.js`. That function already does a passive `checkQueue` on its own channel, with a 1 s timeout and a 1 s cache, and it never rejects: it returns `null` on failure. `null` → throw → `'error'`. No new AMQP code and no change to `publisher.js`.
- `run(name, fn)`: `withTimeout(Promise.resolve().then(fn), CHECK_TIMEOUT_MS)` → `'ok'`. On any error it logs `logger.warn({ check: name, name: err.name, code: err.code }, 'health check failed')` and returns `'error'`.
- Handler: `const [postgres, redis, rabbitmq] = await Promise.all([run(...), run(...), run(...)])`. All ok → `200 { status: 'ok', postgres, redis, rabbitmq }`. Otherwise → `503 { status: 'error', postgres, redis, rabbitmq }`, where each field is `'ok'` or `'error'`, so the failing dependency is marked.
- Exports the router as the module, plus `router.close()`, which quits the health Redis client (test-writer can use it to avoid open handles). `server.js` is not in the file list and is not changed. `process.exit` at shutdown ends the client.

### api/eslint.config.js
- Ignores: `node_modules/`, `coverage/`.
- `@eslint/js` `configs.recommended`.
- `**/*.js`: `sourceType: 'commonjs'`, `ecmaVersion: 'latest'`, `globals.node`.
- `tests/**/*.js`: also `globals.jest`.
- If the installed major version recommends `defineConfig` from `eslint/config`, use it. `/build` checks this against the installed version's docs.

### Prettier
- `.prettierrc.json`: `{ "singleQuote": true, "trailingComma": "all", "printWidth": 100 }`. This matches the existing style (single quotes, trailing commas, wrapping near 100).
- `.prettierignore`: `node_modules`, `package-lock.json`, `coverage`, `prisma/migrations`.

### package.json scripts
- `"lint": "eslint ."`, `"format": "prettier --write ."`, `"format:check": "prettier --check ."`.

### worker/ruff.toml
- `target-version = "py311"`, plus `[lint] select = ["E4", "E7", "E9", "F"]` (Ruff's documented default set, stated explicitly). Ruff already respects `.gitignore`, so no extra excludes.

### .github/workflows/ci.yml
- `name: CI`, `on: [pull_request, push]`.
- Actions: `actions/checkout`, `actions/setup-node`, `actions/setup-python`, each at the major version its README names (currently `@v7` for all three; `/build` confirms this against the READMEs).
- **Job `api`** (`ubuntu-latest`, `defaults.run.working-directory: api`):
  - env: `DATABASE_URL=postgresql://app:change-me@localhost:5432/inference`, `RABBITMQ_URL=amqp://app:change-me@localhost:5672`, `REDIS_URL=redis://localhost:6379`, `API_KEYS=demo-key-1,bench-key`. `RATE_LIMIT_PER_MIN` and `MAX_QUEUE_DEPTH` are not set, so `tests/setup/redis.js` keeps its test defaults.
  - services, with ports mapped to localhost:
    - `postgres:16`, with env `POSTGRES_USER/PASSWORD/DB` from `.env.example` and health check `pg_isready -h 127.0.0.1 -U app -d inference`.
    - `redis:7`, with health check `redis-cli ping`.
    - `rabbitmq:3-management`, with env `RABBITMQ_DEFAULT_USER/PASS` and health check `rabbitmq-diagnostics -q check_port_connectivity`, using a longer start period and more retries.
  - steps:
    1. checkout
    2. setup-node (`node-version: 24`, npm cache keyed on `api/package-lock.json`)
    3. `npm ci`
    4. `npx prisma generate`
    5. `npx prisma migrate deploy`
    6. `npx eslint .`
    7. `npx jest`
- **Job `worker`** (`ubuntu-latest`, `working-directory: worker`):
  - env: the same `DATABASE_URL`.
  - service: `postgres:16` with the same env and health check.
  - steps:
    1. checkout
    2. setup-python (`python-version: '3.11'`, pip cache keyed on `worker/requirements.txt`)
    3. `pip install -r requirements.txt pytest ruff`
    4. Torch check: `python -c "import torch, sys; v = torch.__version__; print(v); sys.exit(0 if '+cpu' in v else 1)"`
    5. Apply the migrations: `for f in ../api/prisma/migrations/*/migration.sql; do psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"; done` (the runner image ships `psql`; the glob sorts by timestamp)
    6. `ruff check .`
    7. `pytest`
- No deploy, build-push or secrets steps.

## Order of operations (for /build)

1. Delete `api/tests/.gitkeep`.
2. Write `api/src/routes/health.js`. Mount it in `api/src/app.js` before `/jobs`.
3. In `api/`: `npm install -D eslint @eslint/js globals prettier`. Read the installed ESLint version's config docs. Write `eslint.config.js`, `.prettierrc.json` and `.prettierignore`. Add the scripts.
4. Run `npx eslint .`. Fix only the flagged lines. Then `npx prettier --write .` and `npx prettier --check .`.
5. `~/venvs/ie-model/bin/pip install ruff`. Write `worker/ruff.toml`. Run `ruff check .` and fix only the flagged lines.
6. Write `.github/workflows/ci.yml` after confirming the action major versions.
7. Stop. No server, containers, curl or tests.

## Error handling

- Every check is bounded by `CHECK_TIMEOUT_MS`. The handler answers in about 1 s at most, even when a dependency hangs.
- Checks never throw out of `run()`. A late rejection after a timeout is swallowed.
- Logs carry only `{check, name, code}`. Never a URL, `err.message` or the whole `err`, because they may carry credentials (this matches the existing modules).
- When Redis is down, the ioredis client keeps reconnecting in the background. The no-op `'error'` listener prevents crashes and log floods, and `/health` recovers by itself after `docker compose start redis`.
- If RabbitMQ is down, `depth()` returns `null`. Its 1 s cache means a recovery shows up within about 1 s.
- An unexpected error in the handler goes to `next(err)` and the existing `errorHandler`.

## How each acceptance criterion is met

1. **API run from `api/` with `../.env`**: `/health` needs no config beyond what `loadConfig` already requires.
2. **200 with all three `ok`**: `SELECT 1`, `PING` and `checkQueue` all succeed against the compose services on localhost.
3. **503 with `redis` marked**: after `docker compose stop redis`, `ping()` fails or times out within 1 s, so `redis: 'error'` and the status is 503. `docker compose start redis` restores 200.
4. **`npx eslint . && npx prettier --check .` passes**: the config is in place and `/build` has fixed the flagged lines.
5. **`ruff check .` passes**: `ruff.toml` is in place and `/build` has fixed the flagged lines.
6. **CI succeeds for both jobs**: the service containers have health checks, so the steps wait for them. The schema is created by `migrate deploy` (api) and by psql applying the committed migrations (worker). Tests run against real services.

## Verification — Run by /validate only

- test-writer adds Supertest cases for `/health` (200 when healthy; 503 with one dependency mocked down and that field `'error'`), then test-runner runs Jest and pytest.
- Stop the compose `api` and `worker` containers. Run `cd api && node --env-file=../.env src/server.js`, then `curl -s -i http://localhost:3000/health` → 200, all `ok`.
- `docker compose stop redis` → `curl` → 503 with `"redis":"error"`. Then `docker compose start redis`.
- `(cd api && npx eslint . && npx prettier --check .)` and `(cd worker && ~/venvs/ie-model/bin/ruff check .)` pass.
- `gh run list --limit 3` shows the PR's CI run with success for both jobs.
