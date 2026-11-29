# f1-2 Tasks

- [x] 1. Create `docker-compose.yml` with the top-level `services:` key and a top-level `volumes:` block declaring `pgdata` and `rabbitmq-data`. Files: `docker-compose.yml`
- [x] 2. Add the `postgres` service: image `postgres:16`; `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB` via `${VAR:?}`; port `127.0.0.1:5432:5432`; volume `pgdata:/var/lib/postgresql/data`. Files: `docker-compose.yml`
- [x] 3. Add the postgres healthcheck: `CMD-SHELL pg_isready -h 127.0.0.1 -U $$POSTGRES_USER -d $$POSTGRES_DB`; interval 5s, timeout 5s, retries 10, start_period 10s. Files: `docker-compose.yml`
- [x] 4. Add the `redis` service: image `redis:7`; port `127.0.0.1:6379:6379`. Files: `docker-compose.yml`
- [x] 5. Add the redis healthcheck: `CMD-SHELL [ "$$(redis-cli ping)" = PONG ]`; interval 5s, timeout 5s, retries 10, start_period 10s. Files: `docker-compose.yml`
- [x] 6. Add the `rabbitmq` service: image `rabbitmq:3-management`; `hostname: rabbitmq`; `RABBITMQ_DEFAULT_USER` and `RABBITMQ_DEFAULT_PASS` via `${VAR:?}`; ports `127.0.0.1:5672:5672` and `127.0.0.1:15672:15672`; volume `rabbitmq-data:/var/lib/rabbitmq`. Files: `docker-compose.yml`
- [x] 7. Add the rabbitmq healthcheck: `CMD rabbitmq-diagnostics -q check_port_connectivity`; interval 5s, timeout 5s, retries 10, start_period 30s. Files: `docker-compose.yml`
- [x] 8. Check the file has no `container_name`, `env_file`, `api` or `worker` entries, and that `docker compose config --quiet` exits 0. Files: `docker-compose.yml`