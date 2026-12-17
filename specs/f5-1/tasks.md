# f5-1 Tasks: Dockerfiles for API and worker

/tasks and /build must not run `docker build` or `docker run`, and must not write or run tests or scripts. /validate does that.

- [x] 1. Confirm against the docs, without guessing:
  - Prisma 7's Docker guide: a Debian slim Node image needs the `openssl` apt package.
  - The official PyTorch Linux CPU install instructions use `https://download.pytorch.org/whl/cpu`, the URL already in `worker/requirements.txt`.
  - PyPI has `psycopg-binary` 3.3 wheels for cp311 on manylinux x86_64 and aarch64, with libpq bundled, so no `libpq5` is needed.
  Files: none (read-only)
- [x] 2. Create `api/.dockerignore` with `.env`, `node_modules`, `__pycache__` and `.venv`. Files: `api/.dockerignore`
- [x] 3. Create `api/Dockerfile`, dependencies first:
  - `FROM node:24-slim`.
  - Install `openssl` with `--no-install-recommends` and clean the apt lists.
  - `WORKDIR /app`.
  - `COPY package.json package-lock.json prisma.config.js ./` and `COPY prisma ./prisma`.
  - `RUN npm ci`, without `--omit=dev`.
  Files: `api/Dockerfile`
- [x] 4. Add the rest of `api/Dockerfile`:
  - `RUN DATABASE_URL="postgresql://placeholder:placeholder@localhost:5432/placeholder" npx prisma generate`, with the placeholder inline for that command only and no `ENV` or `ARG`.
  - `COPY src ./src`.
  - `ENV NODE_ENV=production` and `EXPOSE 3000`.
  - `CMD ["sh", "-c", "npx prisma migrate deploy && exec node src/server.js"]`.
  Files: `api/Dockerfile`
- [x] 5. Create `worker/.dockerignore` with `.env`, `node_modules`, `__pycache__` and `.venv`. Files: `worker/.dockerignore`
- [x] 6. Create `worker/Dockerfile`, dependencies first:
  - `FROM python:3.11-slim`.
  - `ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HOME=/app/.cache/huggingface`.
  - `WORKDIR /app`.
  - `COPY requirements.txt .` and `RUN pip install --no-cache-dir -r requirements.txt`.
  - No apt packages (no `libpq5`).
  Files: `worker/Dockerfile`
- [x] 7. Add the model bake-in to `worker/Dockerfile`:
  - `COPY model.py .`.
  - `ARG MODEL_NAME=distilbert/distilbert-base-uncased-finetuned-sst-2-english` and `ENV MODEL_NAME=${MODEL_NAME}`.
  - `RUN python -c "import model; model.load()"`.
  - Then `ENV HF_HUB_OFFLINE=1`.
  Files: `worker/Dockerfile`
- [x] 8. Finish `worker/Dockerfile` with `COPY db.py worker.py ./` and `CMD ["python", "worker.py"]`. Files: `worker/Dockerfile`
- [x] 9. Check all four files against the design rules:
  - No `COPY . .` and no `.env` copied.
  - No `ENV` or `ARG` holding a URL or secret.
  - Dependency files are copied before code.
  - `npm ci` runs without `--omit=dev`.
  - The model is downloaded at build time, and `HF_HUB_OFFLINE=1` is set after it.
  - `tests/` is never copied.
  Files: `api/Dockerfile`, `api/.dockerignore`, `worker/Dockerfile`, `worker/.dockerignore`
