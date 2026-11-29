# f1-2 Infrastructure containers: Postgres, Redis, RabbitMQ

## Goal

Create `docker-compose.yml` with three services: Postgres, Redis and RabbitMQ.

## Scope

- Images: `postgres:16`, `redis:7`, `rabbitmq:3-management`.
- Credentials read from `.env`.
- Named volumes for Postgres data and RabbitMQ data.
- One healthcheck per service, using the readiness command from each image's docs (not guessed).
- Publish ports 5432, 6379, 5672 and 15672 to localhost only, for development.

## Out of scope

- `api` and `worker` services.
- `container_name` keys.

## Files

- `docker-compose.yml` (create)

## Acceptance criteria

1. After `docker compose up -d`, `docker compose ps` shows all three services healthy.
2. `docker compose exec redis redis-cli ping` prints `PONG`.
3. `docker compose exec rabbitmq rabbitmq-diagnostics ping` succeeds.
4. `q 'SELECT 1;'` returns one row with `1`.
5. http://localhost:15672 accepts the user from `.env`.
