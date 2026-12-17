# f5-2 Design: Compose services and smoke test

## Context
f5-1 built the API and worker images. f5-2 runs them in Compose next to postgres, rabbitmq and redis, scales the worker with `--scale`, and adds `scripts/smoke.sh` to show 20 jobs completing end to end. The root `.env` URLs point at localhost, so the containers need service-name URLs built by Compose interpolation, with no passwords written into `docker-compose.yml`.

Constraints: scale only with `--scale`. `smoke.sh` never polls without a timeout. No task runs `docker compose up`, starts a container, runs `smoke.sh` or writes tests (`/validate` does that). `/build` may check the compose file only with `docker compose config -q`. It must never run `docker compose config` without `-q`, because that prints the `.env` passwords. `/build` must `chmod +x scripts/smoke.sh`.

## Modules

### 1. `docker-compose.yml` (edit): add two services after `rabbitmq`
A YAML anchor `x-app-env: &app-env` at the top level holds the shared `environment` block, so the URLs are written once:
```yaml
x-app-env: &app-env
  DATABASE_URL: postgresql://${POSTGRES_USER:?...}:${POSTGRES_PASSWORD:?...}@postgres:5432/${POSTGRES_DB:?...}
  RABBITMQ_URL: amqp://${RABBITMQ_DEFAULT_USER:?...}:${RABBITMQ_DEFAULT_PASS:?...}@rabbitmq:5672
  REDIS_URL: redis://redis:6379
```
- `api`: `build: ./api`, `ports: ["3000:3000"]`, `env_file: .env`, `environment: *app-env`, `depends_on` postgres and rabbitmq with `condition: service_healthy`, `restart: unless-stopped`.
- `worker`: `build: ./worker`, `env_file: .env`, `environment: *app-env`, the same `depends_on`, and `restart: unless-stopped`. It has no `container_name`, no `deploy.replicas` and no `ports`, so `--scale worker=3` works.
- `environment` overrides `env_file`, so the localhost URLs from `.env` are replaced inside the containers. Only `${VAR}` references appear in the file, never a literal password.
- redis is not in `depends_on`, because the spec names only postgres and rabbitmq.

### 2. `.env.example`: no change
Every variable the containers read (`DATABASE_URL`, `RABBITMQ_URL`, `REDIS_URL`, `MODEL_NAME` and the five `POSTGRES_*`/`RABBITMQ_DEFAULT_*` values) already exists.

### 3. `scripts/smoke.sh` (create, `chmod +x`)
Bash with `set -u`. It uses only curl, plus node to parse JSON. No jq.

## Functions (in smoke.sh)
- Config: `API=${API:-http://localhost:3000}`, `TOTAL=20`, `TIMEOUT=60`. If `$H` is set and not empty, the header args are `(-H "$H")`; otherwise the array is empty. `$H` is the full header line, as in the CLAUDE.md shell setup.
- `json_field FIELD`: reads stdin and runs `node -e` to print `JSON.parse(stdin)[FIELD]`, or an empty string if parsing fails.
- The script must run on macOS's `/bin/bash` 3.2, where `"${HDR[@]}"` on an empty array fails under `set -u`. Every curl call therefore builds the header arguments with the idiom `${HDR[@]+"${HDR[@]}"}`. The alternative is to leave out `set -u`.
- `submit`: `curl -s --max-time 10 -H 'Content-Type: application/json' ${HDR[@]+"${HDR[@]}"} -d '{"text":"..."}' "$API/jobs" | json_field jobId`.
- `status ID MAX_TIME`: `curl -s --max-time "$MAX_TIME" ${HDR[@]+"${HDR[@]}"} "$API/jobs/$ID" | json_field status`. The caller passes min(10, seconds left before the deadline).

## Order of operations
1. Submit 20 jobs and store the non-empty jobIds in an array. A failed submit leaves no id and cannot count as done.
2. When polling starts, set one deadline, `deadline = SECONDS + 60`, shared by all jobs.
3. Poll each id in a loop. Before each status call, compute `left = deadline - SECONDS`; if `left <= 0`, stop polling that id. Otherwise call `status` with `--max-time` of min(10, left). If it is `done`, count it; if `failed`, stop polling that id; otherwise `sleep 1` and retry.
4. Print exactly `"$N/20 done"`.
5. `[ "$N" -eq 20 ]` or `exit 1`; otherwise exit 0.

## Error handling
- Every submit call has `--max-time 10`. The deadline is checked before every status call, and that call's `--max-time` is capped at the seconds left, so polling can never run past 60 s after it starts.
- If the API is down, curl or node output is empty: the submit records no id, and polling runs until the deadline. The result is under 20, so the script exits 1.
- `failed` ends polling for that job early.
- Compose: `${VAR:?msg}` interpolation makes `docker compose` fail with a clear message when a variable is missing from `.env`.
- Before acceptance, stop any API on the Mac that uses port 3000. This is a manual `/validate` precondition (`lsof -i :3000`), not a file change. `scripts/verify/f5-2.sh` never kills a process on port 3000. If something other than the compose `api` is listening there before the stack starts, it prints a message and exits 1.

## /build steps
1. Edit `docker-compose.yml` as described above.
2. Create `scripts/smoke.sh` and run `chmod +x scripts/smoke.sh`.
3. Check with `docker compose config -q` only, and `bash -n scripts/smoke.sh`.

## How each acceptance criterion is met
1. `docker compose up -d --build --scale worker=3`: the `build` contexts and the absence of `container_name`, `replicas` and worker ports allow scaling.
2. `docker compose ps` shows api, worker-1..3, postgres, redis and rabbitmq: there are six services, and the worker is scaled to 3.
3. `rabbitmqctl list_queues name consumers` shows 3 consumers on `inference.jobs`: each worker container connects with `RABBITMQ_URL=...@rabbitmq:5672` and consumes once.
4. `./scripts/smoke.sh; echo exit=$?` prints `20/20 done` and `exit=0`: 20 submits, polling with a timeout, then an exact print and exit code.

## Verification
**Run by /validate only. /tasks and /build must not run these commands.**

Note: for up to about 30 seconds after `up -d`, the consumer count can be below 3 while the workers load the model. /validate waits and checks again before judging it.

```sh
lsof -ti :3000 && echo "stop the local API first"
docker compose up -d --build --scale worker=3
docker compose ps
docker compose exec -T rabbitmq rabbitmqctl list_queues name consumers   # inference.jobs 3
H='X-API-Key: demo-key-1' ./scripts/smoke.sh; echo exit=$?                # 20/20 done, exit=0
grep -n 'change-me' docker-compose.yml || echo "no literal passwords"
```

