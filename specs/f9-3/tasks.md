# f9-3 Tasks

`/build` runs no ssh, starts or stops no containers, runs no curl, and writes or runs no tests. `/validate` runs the checks.

## Repo files

- [x] 1. Add `deploy: 'f9-3'` after `rabbitmq` in the `res.json` call. Leave `status`, `postgres`, `redis` and `rabbitmq` unchanged. File: `api/src/routes/health.js`
- [x] 2. Create the workflow with these top-level settings. File: `.github/workflows/deploy.yml`
  - Trigger: `on.workflow_run` with `workflows: [CI]`, `types: [completed]`, `branches: [main]`.
  - `permissions: contents: read`.
  - `concurrency: {group: deploy, cancel-in-progress: false}`.
- [x] 3. Add the `build-push` job. File: `.github/workflows/deploy.yml`
  - Guard: `if: github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push'`.
  - Permissions: `contents: read`, `packages: write`.
  - `actions/checkout@v7` with `ref: github.event.workflow_run.head_sha`.
  - `docker/setup-buildx-action@v4`.
  - `docker/login-action@v4`: registry `ghcr.io`, username `github.actor`, password `secrets.GITHUB_TOKEN`.
- [x] 4. Add the `ie-api` build step: `docker/build-push-action@v7`, context `./api`, `platforms: linux/amd64`, `push: true`, tags `ghcr.io/abhinavraj-git/ie-api:<head_sha>` and `:latest`. File: `.github/workflows/deploy.yml`
- [x] 5. Add the `ie-worker` build step: the same settings with context `./worker`, plus `build-args: MODEL_NAME=distilbert/distilbert-base-uncased-finetuned-sst-2-english`. File: `.github/workflows/deploy.yml`
- [x] 6. Add the `deploy` job. File: `.github/workflows/deploy.yml`
  - `needs: build-push`.
  - Uses `appleboy/ssh-action@v1`: host `secrets.VM_HOST`, username `secrets.VM_USER`, key `secrets.VM_SSH_KEY`.
  - Env: `TAG=<head_sha>` and `DOMAIN=secrets.DOMAIN`, passed with `envs: TAG,DOMAIN`.
  - Script:
    1. `set -eu`.
    2. `cd ~/app`, then `export TAG`.
    3. `docker compose --env-file .env -f docker-compose.prod.yml pull`.
    4. `docker compose --env-file .env -f docker-compose.prod.yml up -d --scale worker=1`.
    5. Health gate: up to 30 tries, 10 s apart, of `curl -fsS "https://$DOMAIN/health"`. Stop with exit 0 on the first success; otherwise `exit 1`.
  - No `set -x` and no `echo` of any secret.
- [x] 7. Add a `## Rollback` section: the exact one-line command to redeploy a previous SHA in `~/app`, and a note that re-running that commit's deploy run from the Actions tab also works. File: `README.md`

## Printed blocks

Print these one at a time for the user to run. Nothing is saved to a file, and no private key or `.env` is printed.

- [x] 8. Security group: SSH 22 from `0.0.0.0/0`. Then check that `sudo sshd -T | grep -i passwordauthentication` prints `no`.
- [x] 9. Deploy key on the Mac: `ssh-keygen -t ed25519 -N '' -f ~/.ssh/ie_deploy -C ie-deploy`, then `ssh-copy-id -i ~/.ssh/ie_deploy.pub ubuntu@$VM_IP`.
- [x] 10. 2 GB swap file on the VM: `fallocate`, then `chmod 600`, `mkswap`, `swapon`, and an `/etc/fstab` line.
- [x] 11. DNS: `dig +short 52-66-244-193.sslip.io` must print the VM IP.
- [x] 12. Deploy files: `ssh mkdir ~/app`, then `scp deploy/docker-compose.prod.yml deploy/Caddyfile` into it.
- [x] 13. `.env`:
  - Create `~/app/.env` from `.env.example` plus `DOMAIN=52-66-244-193.sslip.io`.
  - Set new `POSTGRES_PASSWORD`, `RABBITMQ_DEFAULT_PASS` and `API_KEYS` values, each from `openssl rand -hex 16`.
  - Run `chmod 600`. The file is never printed.
- [x] 14. GHCR login on the VM: `docker login ghcr.io -u abhinavraj-git --password-stdin` with a `read:packages` PAT.
- [x] 15. GitHub Secrets on the web page:
  - Go to Settings, then Secrets and variables, then Actions, then New repository secret.
  - Add `VM_SSH_KEY`, `VM_HOST`, `VM_USER` and `DOMAIN`.
  - Copy the private key with `pbcopy < ~/.ssh/ie_deploy` and paste it.
- [x] 16. Fallback block, run only if the first automated deploy fails: in `~/app`, `export TAG=<sha>`, then `pull`, then `up -d --scale worker=1`.
