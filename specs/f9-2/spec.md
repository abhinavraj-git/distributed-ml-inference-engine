# f9-2 Provision the VM, production compose and Caddyfile

## Goal

Provision the VM and write the production compose file and Caddyfile.

## Scope

- Print a console checklist (printed, not saved) that the user follows themselves:
  - Ubuntu LTS EC2 instance (4 GB RAM recommended; 2 GB works with 1 or 2 workers)
  - Key pair
  - Security group with SSH from the user's IP only, plus 80 and 443
  - An AWS billing alert
  - Then the Docker install commands from Docker's official Ubuntu page (not guessed)
- `deploy/docker-compose.prod.yml`:
  - Images `ghcr.io/abhinavraj-git/ie-api:${TAG}` and `ghcr.io/abhinavraj-git/ie-worker:${TAG}`
  - No `build` keys
  - `restart: unless-stopped`
  - Memory limits
  - 2 worker replicas
  - Only `caddy` publishes ports (80, 443); `postgres`, `redis`, `rabbitmq` and `api` publish none (the RabbitMQ UI included)
  - A named volume for Caddy's data
  - `TEST_HOOKS` never `1`
  - `postgres`, `redis` and `rabbitmq` are the same services as in `docker-compose.yml` (same images, healthchecks and named volumes)
  - The `api` and `worker` environment uses the same Compose interpolation as `docker-compose.yml` (service-name URLs built from `POSTGRES_*` and `RABBITMQ_DEFAULT_*`, secrets as `${VAR:?...}`)
  - No password is written in the file
- `deploy/Caddyfile`: `{$DOMAIN} { reverse_proxy api:3000 }`, with `DOMAIN` passed to the `caddy` service from the VM's `.env`. The real domain is not decided yet, so none is written.

## Out of scope

- Any file not listed under Files. Expected exceptions: `scripts/verify/f9-2.sh` (added by /validate's test-writer), `PROGRESS.md` and `specs/f9-2/`.
- Saving the VM checklist to a file.
- Writing a real domain.

## Files

- `deploy/docker-compose.prod.yml` (create)
- `deploy/Caddyfile` (create)

## Acceptance criteria

1. `export VM_IP=<your-vm-public-ip>; ssh ubuntu@$VM_IP 'docker --version && docker compose version'` prints both.
2. `docker compose --env-file .env -f deploy/docker-compose.prod.yml config --quiet && echo ok` prints `ok` (a warning that `TAG` is unset is fine).
3. `grep -n -A2 'ports' deploy/docker-compose.prod.yml` shows ports only for `caddy`.
