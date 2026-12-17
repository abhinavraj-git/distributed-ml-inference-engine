# f9-2 Tasks

Do not run ssh, docker compose, curl or tests. Checks are run by /validate only.

- [x] 1. Create `deploy/Caddyfile` with `{$DOMAIN} { reverse_proxy api:3000 }` (multi-line form). Write no real domain. — `deploy/Caddyfile`
- [x] 2. In `deploy/docker-compose.prod.yml`, add the `x-app-env` anchor, copied verbatim from `docker-compose.yml`. — `deploy/docker-compose.prod.yml`
- [x] 3. Add the `x-app-config` anchor: `API_KEYS`, `RATE_LIMIT_PER_MIN`, `MAX_QUEUE_DEPTH`, `MAX_BATCH_SIZE`, `MAX_BATCH_WAIT_MS`, `MAX_ATTEMPTS`, `MODEL_NAME` and `TORCH_THREADS`, each as `${VAR:?VAR must be set in .env}`, plus the literal `TEST_HOOKS: "0"`. — `deploy/docker-compose.prod.yml`
- [x] 4. Add `postgres`, `redis` and `rabbitmq`, copied from `docker-compose.yml` (same images, environment, `hostname`, healthchecks and named volumes). Leave out `ports`, and add `restart: unless-stopped` and memory limits (512m, 128m and 512m). — `deploy/docker-compose.prod.yml`
- [x] 5. Add `api`: `image: ghcr.io/abhinavraj-git/ie-api:${TAG}`, no `build`, environment merged from both anchors, `depends_on` postgres, rabbitmq and redis (`service_healthy`), no `ports`, `restart: unless-stopped`, 384m limit. — `deploy/docker-compose.prod.yml`
- [x] 6. Add `worker`: `image: ghcr.io/abhinavraj-git/ie-worker:${TAG}`, no `build`, environment merged from both anchors, `depends_on` postgres and rabbitmq (`service_healthy`), `deploy.replicas: 2`, no `container_name`, `restart: unless-stopped`, 900m limit. — `deploy/docker-compose.prod.yml`
- [x] 7. Add `caddy`: `image: caddy:2`, `ports` `80:80` and `443:443`, `DOMAIN: ${DOMAIN}`, volumes `./Caddyfile:/etc/caddy/Caddyfile:ro` and `caddy-data:/data`, `depends_on: [api]`, `restart: unless-stopped`, 128m limit. — `deploy/docker-compose.prod.yml`
- [x] 8. Add top-level `volumes`: `pgdata`, `rabbitmq-data` and `caddy-data`. Make sure no password is written, no `build:` key exists, and the word "ports" appears only under `caddy` (comments included). — `deploy/docker-compose.prod.yml`
- [x] 9. Fetch https://docs.docker.com/engine/install/ubuntu/ with the web-fetch agent and take the apt-repository install commands verbatim. — no files
- [x] 10. Print the VM checklist to the console (not saved): Ubuntu LTS EC2 (4 GB recommended; 2 GB works with 1 or 2 workers), key pair + `chmod 400`, security group (SSH 22 from My IP only, 80 and 443), AWS billing alert, ssh in, the Docker install commands from task 9, `usermod -aG docker ubuntu`. — no files
