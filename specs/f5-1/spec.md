# f5-1 Dockerfiles for API and worker

## Goal

Write Dockerfiles for `api/` and `worker/`.

## Scope

### API image

- Base image `node:24-slim` (Node 20 is end of life).
- Follow Prisma's docs for OpenSSL on Debian slim.
- Copy `package.json`, `package-lock.json`, `prisma/` and `prisma.config.js` before the rest of the code, then install with `npm ci`.
- Do not use `--omit=dev`: `prisma` is a devDependency, and the image needs its CLI to run migrations.
- There is no postinstall hook, so run `prisma generate` explicitly after `npm ci`.
  - Set a placeholder `DATABASE_URL` for that command only, because `prisma.config.js` reads `DATABASE_URL` even for `generate`.
- Start command: `prisma migrate deploy`, then `node src/server.js`.

### Worker image

- Base image: Python 3.11 slim.
- Install `worker/requirements.txt`, which already has the PyTorch CPU index.
  - Check that index against the official PyTorch Linux CPU install instructions; do not guess an index URL.
- Download the model during the build.
  - `MODEL_NAME` is a build argument, defaulting to `distilbert/distilbert-base-uncased-finetuned-sst-2-english`.
  - Set `ENV MODEL_NAME` from it, so `model.load()` finds it at run time.
- The image must work with `--net=none`.

### Both images

- No `.env` and no secrets inside any image.
- Copy dependency files before code.
- `.dockerignore` excludes `.env`, `node_modules`, `__pycache__` and `.venv`.

## Out of scope

- Compose services and the smoke script (f5-2)
- CI and registry push (f9)

## Files

- `api/Dockerfile` (create)
- `api/.dockerignore` (create)
- `worker/Dockerfile` (create)
- `worker/.dockerignore` (create)

## Acceptance criteria

```sh
docker build -t ie-api ./api
docker build -t ie-worker ./worker
docker run --rm --net=none ie-worker python -c "import model as m;print(m.predict(['ok']))"
```

- Both builds succeed.
- The `docker run` prints a `POSITIVE` result with no network.
