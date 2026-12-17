# f9-2 Design: VM provisioning, production compose and Caddyfile

## Context

f9-2 prepares the single AWS VM that will serve the API over HTTPS. It adds a production compose file that pulls images built by CI (referenced by `${TAG}`), plus a Caddyfile so that Caddy handles TLS. Caddy is the only service the internet can reach. Postgres, Redis and RabbitMQ (its UI included) are never reachable from outside. f9-3 adds the build, push and deploy steps.

Design constraints:
- Postgres, Redis, RabbitMQ and the RabbitMQ UI are never reachable from the internet.
- Images are referenced by `${TAG}`.
- Only /validate runs checks. /tasks and /build do not run ssh, start or stop containers, run curl, or write or run tests.
- Only `docker compose config --quiet` is allowed. Plain `docker compose config` would print the `.env` passwords.

## Modules

| File | Kind | Purpose |
|---|---|---|
| `deploy/docker-compose.prod.yml` | create | Production stack: postgres, redis, rabbitmq, api, worker ×2, caddy |
| `deploy/Caddyfile` | create | TLS termination, reverse proxy to `api:3000` |
| VM checklist | printed to the console by /build, not saved | User-run EC2 + Docker setup |

Reused from `docker-compose.yml` (copied verbatim, minus `ports`):
- the `x-app-env` anchor: `DATABASE_URL`, `RABBITMQ_URL` and `REDIS_URL`, built from `POSTGRES_*` and `RABBITMQ_DEFAULT_*` as `${VAR:?...}`, using service-name hosts
- the `postgres`, `redis` and `rabbitmq` blocks: same images (`postgres:16`, `redis:7`, `rabbitmq:3-management`), `hostname: rabbitmq`, same environment, healthchecks and named volumes (`pgdata`, `rabbitmq-data`)

## "Functions" (config units)

There is no code. These are the units of configuration:

1. **`x-app-env` anchor.** The same as dev.
2. **`x-app-config` anchor.** Gives api and worker their settings explicitly instead of through `env_file`, so there is no `../.env` path coupling:
   - `API_KEYS: ${API_KEYS:?API_KEYS must be set in .env}`
   - `RATE_LIMIT_PER_MIN`, `MAX_QUEUE_DEPTH`, `MAX_BATCH_SIZE`, `MAX_BATCH_WAIT_MS`, `MAX_ATTEMPTS`, `MODEL_NAME`, `TORCH_THREADS`, each as `${VAR:?VAR must be set in .env}`
   - `TEST_HOOKS: "0"`. It is a literal and is not interpolated, so a stray `TEST_HOOKS=1` in `.env` has no effect.
3. **Services.** None has a `build` key, and each has `restart: unless-stopped` and `deploy.resources.limits.memory`:
   - `postgres`: dev block without `ports`; 512m
   - `redis`: dev block without `ports`; 128m
   - `rabbitmq`: dev block without `ports` (neither 5672 nor 15672); 512m
   - `api`: `image: ghcr.io/abhinavraj-git/ie-api:${TAG}`; environment from both anchors; `depends_on` postgres, rabbitmq and redis, each `service_healthy`; no `ports`; 384m
   - `worker`: `image: ghcr.io/abhinavraj-git/ie-worker:${TAG}`; environment from both anchors; `depends_on` postgres and rabbitmq (`service_healthy`); `deploy.replicas: 2`; no `container_name`; 900m per replica
   - `caddy`: `image: caddy:2`; `ports: ["80:80", "443:443"]`; `environment: DOMAIN: ${DOMAIN}`; volumes `./Caddyfile:/etc/caddy/Caddyfile:ro` and `caddy-data:/data`; `depends_on: [api]`; 128m
4. **`volumes`:** `pgdata`, `rabbitmq-data`, `caddy-data`.
5. **`deploy/Caddyfile`:**
   ```
   {$DOMAIN} {
   	reverse_proxy api:3000
   }
   ```
   The file contains no real domain. Caddy reads `DOMAIN` from its container env, which comes from the VM's `.env`.

The memory caps add up to about 3.3 GB with 2 workers, which fits a 4 GB VM. On a 2 GB VM, run `--scale worker=1`.

## Order of operations (/build)

1. Write `deploy/Caddyfile`.
2. Write `deploy/docker-compose.prod.yml` (anchors → services → volumes).
3. Fetch https://docs.docker.com/engine/install/ubuntu/ with the web-fetch agent and copy the "Install using the apt repository" commands verbatim, without guessing.
4. Print the VM checklist to the console:
   1. AWS console: launch an Ubuntu LTS EC2 instance (4 GB RAM recommended; 2 GB works with 1 or 2 workers).
   2. Create or download a key pair and run `chmod 400` on the key.
   3. Security group: SSH 22 from My IP only, plus HTTP 80 and HTTPS 443 from anywhere. Nothing else.
   4. Billing: create an AWS Budgets / CloudWatch billing alert.
   5. `ssh -i <key> ubuntu@<ip>`, then run the Docker install commands from step 3.
   6. `sudo usermod -aG docker ubuntu`, then log out and back in.
5. /build stops there. It does not run ssh, docker compose, curl or tests.

## Error handling

- A missing secret or setting in `.env` makes `${VAR:?msg}` fail at config time, and the message names the variable.
- `TAG` unset: compose warns and the image ref is invalid. That is acceptable for `config --quiet`, and f9-3 always sets `TAG`.
- `DOMAIN` unset: compose warns. Caddy then parses `{$DOMAIN} {` as the global options block and exits on the `reverse_proxy` directive, so the failure is loud and Caddy never serves a wrong host.
- A crash or reboot restarts services through `unless-stopped`. Workers start only after postgres and rabbitmq are healthy.
- Memory caps stop one runaway container from OOM-killing the whole VM.
- No password appears in the file. Every credential is interpolated.

## Acceptance criteria → how met

1. `ssh ubuntu@$VM_IP 'docker --version && docker compose version'` prints both. The checklist installs Docker Engine and the compose plugin using the official commands.
2. `docker compose --env-file .env -f deploy/docker-compose.prod.yml config --quiet && echo ok` prints `ok`. Every `:?` variable exists in the local `.env`. Only `TAG` and `DOMAIN` warn.
3. `grep -n -A2 'ports' deploy/docker-compose.prod.yml` shows `ports` only under `caddy`. No other service has a `ports` key, and no comment contains the word "ports".

## Verification

**Run by /validate only. /tasks and /build must not run these commands.**

```sh
export VM_IP=<your-vm-public-ip>
ssh ubuntu@$VM_IP 'docker --version && docker compose version'
docker compose --env-file .env -f deploy/docker-compose.prod.yml config --quiet && echo ok
grep -n -A2 'ports' deploy/docker-compose.prod.yml
grep -n 'build:' deploy/docker-compose.prod.yml          # expect nothing
grep -n 'TEST_HOOKS' deploy/docker-compose.prod.yml      # expect "0" only
```
Never run plain `docker compose config`, because it prints the `.env` passwords.

## After approval

Write this design to `specs/f9-2/design.md`. Write no code.
