# f5-2 Compose services and smoke test

## Goal

Run the API and worker as Docker Compose services alongside postgres, rabbitmq and redis, and add `scripts/smoke.sh` to prove 20 jobs complete end to end.

## Scope

- `docker-compose.yml`:
  - Add an `api` service that builds `./api` and publishes port 3000.
  - Add a `worker` service that builds `./worker`.
  - Both `api` and `worker`:
    - `depends_on` postgres and rabbitmq with `condition: service_healthy`.
    - Read the root `.env` (`env_file`).
    - Set `DATABASE_URL`, `RABBITMQ_URL` and `REDIS_URL` in `environment` (which overrides `env_file`) to URLs that use the service names (`postgres`, `rabbitmq`, `redis`). Build them with Compose interpolation from `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `RABBITMQ_DEFAULT_USER` and `RABBITMQ_DEFAULT_PASS`. The root `.env` URLs use localhost, which is why these overrides are needed.
    - `restart: unless-stopped`.
  - Never write a password into `docker-compose.yml`.
  - `worker` has no `container_name` and no `replicas` setting; scale it with `--scale`.
- `.env.example`: edit only if a container needs a variable that is missing.
- `scripts/smoke.sh` (bash, executable):
  - Uses only bash, curl and node (node only to parse JSON); no jq.
  - API base URL from `$API`, defaulting to `http://localhost:3000`.
  - Sends the `X-API-Key` header from `$H` if set.
  - Submits 20 jobs, then polls each one until it is `done` or `failed`, or 60 seconds pass.
  - Prints exactly `N/20 done`.
  - Exits 1 unless N is 20.
- Before acceptance, stop any API running on the Mac on port 3000.

## Out of scope

- Any change to API or worker source code or Dockerfiles.
- `container_name` or `replicas` on the worker.
- Passwords written literally in `docker-compose.yml`.
- jq or other tools in `smoke.sh` beyond bash, curl and node.
- Edits to `.env.example` that no container needs.

## Files

- `docker-compose.yml` (edit)
- `.env.example` (edit only if a container needs a missing variable)
- `scripts/smoke.sh` (create, executable)

## Acceptance criteria

1. `docker compose up -d --build --scale worker=3` succeeds.
2. `docker compose ps` lists api, three workers, postgres, redis and rabbitmq.
3. `rabbitmqctl list_queues name consumers` shows 3 consumers on `inference.jobs`.
4. `./scripts/smoke.sh; echo exit=$?` prints `20/20 done` and `exit=0`.
