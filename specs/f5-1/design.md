# f5-1 Design: Dockerfiles for API and worker

## Context

The API and worker run only from the host so far (`npm start`, `~/venvs/ie-model`). f5-2 (compose services) and f9 (CI, GHCR, EC2) need container images. f5-1 writes one image per service. The worker image bakes the model in at build time, so it starts with no network. No `.env` or secret ends up in either image: configuration comes from the run-time environment. This step only writes `specs/f5-1/design.md`. No code is written.

## Modules

| File | Change |
|---|---|
| `api/Dockerfile` | **Create.** `node:24-slim` image that runs migrations, then the server. |
| `api/.dockerignore` | **Create.** |
| `worker/Dockerfile` | **Create.** `python:3.11-slim` image with CPU torch and the model baked in. |
| `worker/.dockerignore` | **Create.** |

Facts from the repo that the design relies on:
- `api/package.json`:
  - `prisma` is in `devDependencies`, and `@prisma/client` and `@prisma/adapter-pg` are in `dependencies`.
  - There is no `postinstall` script.
  - The start command is `node src/server.js`.
- `api/prisma.config.js` calls `env('DATABASE_URL')`, which throws if it is unset, even for `prisma generate`.
- `api/src/config.js` and `api/src/db.js` read `DATABASE_URL` and `RABBITMQ_URL` from `process.env` only. There is no dotenv, so the image never needs a `.env`. The port is fixed at 3000.
- `worker/requirements.txt`:
  - `--extra-index-url https://download.pytorch.org/whl/cpu`
  - `torch>=2.15,<2.16`
  - `transformers>=5.24,<5.25`
  - `psycopg[binary]>=3.3,<3.4`
  - `pika>=1.5,<1.6`
- `worker/model.py`: `load()` reads `MODEL_NAME` and calls `pipeline("text-classification", model=name, device="cpu")`.
- `worker/worker.py`: started by `python worker.py` and imports `db` and `model` from its own directory.

## `api/Dockerfile` (in order)

1. `FROM node:24-slim`
2. `RUN apt-get update -y && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*`
   - Prisma's docs for Debian slim images say to install `openssl`, because the slim image doesn't ship it and Prisma's schema engine (used by `migrate deploy`) detects and links against it.
   - It is installed **before** `npm ci`, so Prisma picks the matching `debian-openssl-3.0.x` engine.
   - /build confirms this against the Prisma 7 Docker docs, without guessing.
3. `WORKDIR /app`
4. Copy the dependency files first:
   - `COPY package.json package-lock.json prisma.config.js ./`
   - `COPY prisma ./prisma`
5. `RUN npm ci`. This installs devDependencies too (no `--omit=dev`), so the `prisma` CLI is in `node_modules/.bin`.
6. `RUN DATABASE_URL="postgresql://placeholder:placeholder@localhost:5432/placeholder" npx prisma generate`
   - The placeholder is set inline for this one command only. It isn't an `ENV` or `ARG`, so it isn't kept in the image config. It isn't a secret, and `generate` never connects.
7. `COPY src ./src`. Only the code is copied, after the dependencies, so `tests/` never enters the image.
8. `ENV NODE_ENV=production`
9. `EXPOSE 3000`
10. `CMD ["sh", "-c", "npx --no-install prisma migrate deploy && exec node src/server.js"]`
    - `migrate deploy` uses the run-time `DATABASE_URL`.
    - `exec` makes node replace the shell, so it receives signals directly (this helps f8-2 graceful shutdown).
    - `npx --no-install` resolves the local `node_modules/.bin/prisma` and never downloads from the registry. If the CLI were ever missing, the start fails instead of fetching it over the network.

## `worker/Dockerfile` (in order)

1. `FROM python:3.11-slim`
2. `ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HOME=/app/.cache/huggingface`. `HF_HOME` fixes where the model cache lives.
3. `WORKDIR /app`
4. `COPY requirements.txt .`, then `RUN pip install --no-cache-dir -r requirements.txt`.
   - **PyTorch CPU index:** the official PyTorch Linux CPU instructions use `https://download.pytorch.org/whl/cpu`, which is the URL already in `requirements.txt`. /build re-checks the URL against pytorch.org and does not guess or change it.
     - The file uses `--extra-index-url`, so pip sees both PyPI and the CPU index.
     - On linux/amd64 the CPU index's `2.15.x+cpu` wheel wins, because a local version label sorts above the bare PyPI version.
     - On linux/arm64, PyPI's torch wheel is CPU-only anyway.
     - /validate checks for no `nvidia-*` packages and that `torch.__version__` ends in `+cpu` on amd64.
   - **psycopg:** `psycopg[binary]` installs `psycopg-binary`, a manylinux wheel that bundles its own libpq. So **no `libpq5` apt package is installed**. /build confirms that a `psycopg-binary` wheel exists for cp311 on linux x86_64 and aarch64.
5. `COPY model.py .`
6. `ARG MODEL_NAME=distilbert/distilbert-base-uncased-finetuned-sst-2-english`, then `ENV MODEL_NAME=${MODEL_NAME}`. The ENV carries the build argument into run time.
7. `RUN python -c "import model; model.load()"`
   - This downloads the model and tokenizer into `$HF_HOME` at build time, using the same code path the worker uses at run time.
   - Changing `db.py` or `worker.py` later does not invalidate this layer.
8. `ENV HF_HUB_OFFLINE=1`
   - From here on, transformers reads only the baked cache and never tries the hub. That makes `--net=none` work without waiting on a timeout.
9. `COPY db.py worker.py ./`. The code goes after the dependencies and the model. `tests/` is never copied.
10. `CMD ["python", "worker.py"]`
    - It runs from `/app`, which holds `model.py`, `db.py` and `worker.py`.
    - `DATABASE_URL` and `RABBITMQ_URL` come from the run-time environment (f5-2).

## `.dockerignore` (both directories)

```
**/.env
.env.*
**/node_modules
**/__pycache__
**/.venv
tests
.pytest_cache
```

The build contexts are `./api` and `./worker`. The root `.env` is outside both contexts anyway, and the ignore files also guard against an `.env` ever placed inside one. Docker matches plain patterns from the context root only, so the `**/` forms exclude `.env`, `node_modules`, `__pycache__` and `.venv` in every directory (for example `worker/tests/__pycache__`). `.env.*` covers variants such as `.env.local`. `tests` and `.pytest_cache` keep the build context small. No `COPY . .` is used: both Dockerfiles copy named files only.

## Functions

No application code changes. The images reuse the existing entry points:
- `node src/server.js` and the `prisma migrate deploy` CLI.
- `model.load()` (called at build time) and `python worker.py` (the default CMD).

## Order of operations

- **API build:** base → openssl → dependency files → `npm ci` → `prisma generate` (placeholder URL) → `src/`.
- **API run:** `prisma migrate deploy` (exits non-zero on failure, so `&&` stops the start) → `exec node src/server.js`.
- **Worker build:** base → `requirements.txt` → `pip install` → `model.py` → `MODEL_NAME` ARG/ENV → model download → `HF_HUB_OFFLINE=1` → `db.py` and `worker.py`.
- **Worker run:** `python worker.py`, with the model loaded from the local cache.

## Error handling

| Case | Result |
|---|---|
| openssl missing in the API image | Prevented by step 2. Without it, Prisma warns and `migrate deploy` fails to load the schema engine. |
| `prisma generate` without `DATABASE_URL` | Prevented by the inline placeholder. Without it, `prisma.config.js` throws and the build fails. |
| `DATABASE_URL` or `RABBITMQ_URL` not given at run time | `migrate deploy` fails, or `loadConfig()` exits with code 1. The container stops, and f5-2's restart policy applies. Nothing is baked in to fall back on. |
| Migration fails | `&&` stops `node` from starting, so the container exits non-zero. |
| Model download fails at build time | `model.load()` raises, the `RUN` fails and the build fails. A broken image is never produced. |
| `--net=none` at run time | `HF_HUB_OFFLINE=1` plus the baked cache means no network call is made. |
| A CUDA torch wheel gets pulled | Caught by /validate's `+cpu` / no-`nvidia-*` check. |

## How each acceptance criterion is met

- **`docker build -t ie-api ./api` succeeds:** the dependency files are present for `npm ci`, openssl is installed, the placeholder URL lets `prisma generate` run, and `src/` is copied.
- **`docker build -t ie-worker ./worker` succeeds:** the CPU torch, transformers, psycopg-binary and pika wheels install, and `model.load()` downloads the default model.
- **`docker run --rm --net=none ie-worker python -c "import model as m;print(m.predict(['ok']))"` prints POSITIVE with no network:**
  - `ENV MODEL_NAME` is set from the build argument.
  - The model files are in `$HF_HOME` from build step 7.
  - `HF_HUB_OFFLINE=1` stops any hub call.
  - The working directory `/app` holds `model.py`.
  - `predict(['ok'])` returns `[{'label': 'POSITIVE', 'score': …}]`.

## Verification

**Run by /validate only. /tasks and /build must not run these commands.**

- `docker build -t ie-api ./api`
- `docker build -t ie-worker ./worker`
- `docker run --rm --net=none ie-worker python -c "import model as m;print(m.predict(['ok']))"` → a `POSITIVE` result.
- No `.env` or secrets in either image:
  - `docker run --rm ie-api sh -c 'ls -a /app; env'` shows no `.env` file and no `DATABASE_URL` or `RABBITMQ_URL`.
  - The same check for `ie-worker`.
  - `docker history --no-trunc` shows no credentials.
- psycopg imports in the worker image: `docker run --rm --net=none ie-worker python -c "import psycopg; print(psycopg.pq.version())"`.
- CPU torch only: `docker run --rm ie-worker sh -c "pip list | grep -i nvidia; python -c 'import torch; print(torch.__version__)'"`.
- /validate's test-writer writes any scripts or tests for this.
