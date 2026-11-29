# f1-2 Design: infrastructure containers

## Context
Spec `specs/f1-2/spec.md`: one new file, `docker-compose.yml`, with Postgres, Redis and RabbitMQ for local development. Constraint: each healthcheck must call a command that is present in its image and keeps failing until the service is ready. The credentials already live in `.env` and `.env.example` (`POSTGRES_USER/PASSWORD/DB`, `RABBITMQ_DEFAULT_USER/PASS`).

## Modules (services in `docker-compose.yml`)
| Service | Image | Env (from `.env` via `${VAR:?}` interpolation) | Ports | Volume |
|---|---|---|---|---|
| `postgres` | `postgres:16` | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | `127.0.0.1:5432:5432` | `pgdata:/var/lib/postgresql/data` |
| `redis` | `redis:7` | none | `127.0.0.1:6379:6379` | none (spec lists only PG and RMQ) |
| `rabbitmq` | `rabbitmq:3-management` | `RABBITMQ_DEFAULT_USER`, `RABBITMQ_DEFAULT_PASS` | `127.0.0.1:5672:5672`, `127.0.0.1:15672:15672` | `rabbitmq-data:/var/lib/rabbitmq` |

- Top-level `volumes: { pgdata: {}, rabbitmq-data: {} }`.
- `rabbitmq` sets `hostname: rabbitmq`. RabbitMQ names its data directory after the node name (`rabbit@<hostname>`), so a fixed hostname keeps the volume's data when the container is recreated. This is not a `container_name` key.
- No `container_name`, no `api` or `worker` services, no `env_file`. The variables come in only through interpolation, so the other app variables in `.env` never reach these containers.

## Functions (healthchecks)
- **postgres:** `["CMD-SHELL", "pg_isready -h 127.0.0.1 -U $$POSTGRES_USER -d $$POSTGRES_DB"]`. `pg_isready` ships in the image. During first-boot init, the entrypoint's temporary server listens only on the Unix socket, so checking over TCP fails until the real server is up.
- **redis:** `["CMD-SHELL", "[ \"$$(redis-cli ping)\" = PONG ]"]`. `redis-cli` ships in the image. The check passes only on the literal `PONG`, so a `LOADING` or error reply still fails, whatever exit code `redis-cli` returns.
- **rabbitmq:** `["CMD", "rabbitmq-diagnostics", "-q", "check_port_connectivity"]`. This is the RabbitMQ monitoring guide's stage-3 health check, and it fails until the AMQP and management listeners accept connections. `ping` (stage 1) can pass before the listeners are up, so it is not used.
- Timings: `interval: 5s`, `timeout: 5s`, `retries: 10`. `start_period: 10s` for postgres and redis, `30s` for rabbitmq.

## Order of operations
1. `docker compose up -d` reads `.env` and interpolates the credentials.
2. Docker Compose creates the network and the named volumes, then starts all three services in parallel. They have no `depends_on`, because none depends on another.
3. Each service is `starting` until its healthcheck passes, then `healthy`.

## Error handling
- A missing credential variable stops `compose up` with a clear message (`${VAR:?}`), so no container starts with empty credentials.
- A service that never becomes ready ends up `unhealthy` after `start_period` plus the retries, which `docker compose ps` shows.
- Binding to `127.0.0.1` keeps the ports off external interfaces.
- Known limit: Postgres and RabbitMQ create their users only when the volume is empty. If the credentials in `.env` change later, remove the volumes with `docker compose down -v`.

## Acceptance criteria → how met
1. **All three healthy in `ps`:** each service has a healthcheck that passes only when the service is ready.
2. **`redis-cli ping` prints `PONG`:** the redis service runs with default config and no auth.
3. **`rabbitmq-diagnostics ping` succeeds:** the CLI is in the image, and `hostname` keeps the node name stable.
4. **`q 'SELECT 1;'` returns 1:** the `app` user and `inference` database come from `POSTGRES_USER` and `POSTGRES_DB`, which match the `q` helper.
5. **The management UI at :15672 accepts the `.env` user:** the `-management` image with the `RABBITMQ_DEFAULT_*` variables, published on `127.0.0.1:15672`.

## Verification
Run `docker compose up -d`. Wait, then run `docker compose ps` and check that all three are healthy. Then run the redis and rabbitmq exec commands, `q 'SELECT 1;'`, and `curl -u app:change-me http://localhost:15672/api/whoami`.

