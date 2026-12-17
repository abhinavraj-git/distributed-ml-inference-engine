# f5-2 Tasks

- [x] 1. Add the top-level `x-app-env: &app-env` anchor with `DATABASE_URL`, `RABBITMQ_URL` (both built with `${VAR:?...}` interpolation from `POSTGRES_*` / `RABBITMQ_DEFAULT_*`, service-name hosts) and `REDIS_URL: redis://redis:6379`. No literal passwords. — `docker-compose.yml`
- [x] 2. Add the `api` service: `build: ./api`, `ports: ["3000:3000"]`, `env_file: .env`, `environment: *app-env`, `depends_on` postgres and rabbitmq with `condition: service_healthy`, `restart: unless-stopped`. — `docker-compose.yml`
- [x] 3. Add the `worker` service: `build: ./worker`, `env_file: .env`, `environment: *app-env`, the same `depends_on`, `restart: unless-stopped`; no `container_name`, no `deploy.replicas`, no `ports`. — `docker-compose.yml`
- [x] 4. Check the compose file with `docker compose config -q` only (never without `-q`). — `docker-compose.yml`
- [x] 5. Confirm `.env.example` needs no change: every variable the containers read is already present. — `.env.example` (read only)
- [x] 6. Create the smoke script header and config: bash shebang, `set -u`, `API=${API:-http://localhost:3000}`, `TOTAL=20`, `TIMEOUT=60`, and a `HDR` array set to `(-H "$H")` only when `$H` is set and not empty. — `scripts/smoke.sh`
- [x] 7. Add `json_field FIELD` (node reads stdin and prints the field, or an empty string if parsing fails), plus `submit` and `status ID`. Each uses `curl -s --max-time 10` with `${HDR[@]+"${HDR[@]}"}` so it works under bash 3.2 with `set -u`. — `scripts/smoke.sh`
- [x] 8. Add the main flow: submit 20 jobs and keep the non-empty ids; set one shared deadline of `SECONDS + 60` when polling starts; poll each id with `sleep 1` until `done` (count it), `failed`, or the deadline; print exactly `"$N/20 done"`; exit 1 unless N is 20. — `scripts/smoke.sh`
- [x] 9. Make the script executable with `chmod +x scripts/smoke.sh`, then syntax-check it with `bash -n scripts/smoke.sh`. — `scripts/smoke.sh`

The commands in the design's Verification block are run by /validate only. No task runs `docker compose up`, starts a container, runs `smoke.sh` or writes tests.
