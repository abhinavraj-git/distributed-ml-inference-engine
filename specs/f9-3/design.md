# f9-3 design: build, push, deploy with health gate and rollback

## Modules
- `.github/workflows/deploy.yml` (new), with two jobs: `build-push` and `deploy`.
- `api/src/routes/health.js`: add `deploy: 'f9-3'` after `rabbitmq` in the one `res.json` call, so it appears in both the 200 and the 503 response. `status`, `postgres`, `redis` and `rabbitmq` stay unchanged.
- `README.md`: a new `## Rollback` section.
- On the VM: `~/app` holds `docker-compose.prod.yml`, `Caddyfile` and `.env` (`chmod 600`, with `DOMAIN=52-66-244-193.sslip.io`).

## Functions (workflow steps)
- **Trigger:**
  - `on.workflow_run`: `workflows: [CI]`, `types: [completed]`, `branches: [main]`.
  - Confirmed in the docs: the `branches` filter matches the branch the triggering run ran on, and the workflow file must be on the default branch.
- **Workflow settings:**
  - Top-level `permissions: contents: read`.
  - `concurrency: {group: deploy, cancel-in-progress: false}`.
- **Commit SHA:**
  - `SHA = github.event.workflow_run.head_sha`. The docs list `head_sha` as a required field of the workflow run object.
  - Confirmed in the docs: for `workflow_run`, `github.sha` is the last commit on the default branch, so the workflow never uses it.
- **`build-push` job:**
  - Guard: `if: workflow_run.conclusion == 'success' && workflow_run.event == 'push'`.
  - Permissions: `contents: read`, `packages: write`.
  - Steps:
    1. `actions/checkout@v7` with `ref: SHA`.
    2. `docker/setup-buildx-action@v4`.
    3. `docker/login-action@v4`: registry `ghcr.io`, username `github.actor`, password `secrets.GITHUB_TOKEN`.
    4. `docker/build-push-action@v7` for `ie-api`: context `./api`, `platforms: linux/amd64`, `push: true`, tags `ghcr.io/abhinavraj-git/ie-api:SHA` and `:latest`. `api/Dockerfile` declares no ARG.
    5. `docker/build-push-action@v7` for `ie-worker`: the same settings with context `./worker`, plus `build-args: MODEL_NAME=distilbert/distilbert-base-uncased-finetuned-sst-2-english`. `MODEL_NAME` is the only ARG in `worker/Dockerfile`.
- **`deploy` job:**
  - `needs: build-push`.
  - Uses `appleboy/ssh-action@v1`: host `secrets.VM_HOST`, username `secrets.VM_USER`, key `secrets.VM_SSH_KEY`.
  - Step env: `TAG=SHA` and `DOMAIN=secrets.DOMAIN`, passed with `envs: TAG,DOMAIN`.
  - Script:
    1. `set -eu` (`script_stop` was removed; the README says to add `set -e`).
    2. `cd ~/app`, then `export TAG`.
    3. `docker compose --env-file .env -f docker-compose.prod.yml pull`.
    4. `docker compose --env-file .env -f docker-compose.prod.yml up -d --scale worker=1`.
    5. Health gate: up to 30 tries, 10 s apart, of `curl -fsS "https://$DOMAIN/health"`. Stop with exit 0 on the first success; otherwise `exit 1`.
  - No `set -x` and no `echo` of any secret.
- **GitHub Secrets** (set by the user; the key is never printed): `VM_HOST`, `VM_USER`, `VM_SSH_KEY`, `DOMAIN`.

## Order of operations
1. `/build` writes the three repo files, then prints one block at a time for the user to run. `/tasks` and `/build` run no ssh, no containers, no curl and no tests.
2. **Preparation blocks**, run before the merge:
   1. Security group: SSH 22 from `0.0.0.0/0`. Then `sudo sshd -T | grep -i passwordauthentication` must print `no`.
   2. Deploy key: on the Mac, `ssh-keygen -t ed25519 -N '' -f ~/.ssh/ie_deploy -C ie-deploy`, then `ssh-copy-id -i ~/.ssh/ie_deploy.pub ubuntu@$VM_IP`.
   3. Swap: `fallocate` 2G, then `chmod 600`, `mkswap`, `swapon`, and an `/etc/fstab` line.
   4. DNS: `dig +short 52-66-244-193.sslip.io` must print the VM IP.
   5. Deploy files: `ssh mkdir ~/app`, then `scp deploy/docker-compose.prod.yml deploy/Caddyfile` into it.
   6. `.env`: the user creates it from `.env.example` plus `DOMAIN`, then runs `chmod 600`. It is never printed.
      - `POSTGRES_PASSWORD`, `RABBITMQ_DEFAULT_PASS` and `API_KEYS` each get a new random value from `openssl rand -hex 16`.
      - No `change-me` password, and neither `demo-key-1` nor `bench-key`, is used on the public VM.
      - The acceptance `POST /jobs` uses the new API key.
   7. GHCR login: new GHCR packages are private by default, so this runs before the first deploy. On the VM: `docker login ghcr.io -u abhinavraj-git --password-stdin` with a `read:packages` PAT.
   8. GitHub Secrets: `gh` is not logged in on this Mac, so use the GitHub web page instead.
      - Go to Settings, then Secrets and variables, then Actions, then New repository secret.
      - Add `VM_SSH_KEY`, `VM_HOST`, `VM_USER` and `DOMAIN`.
      - Copy the private key with `pbcopy < ~/.ssh/ie_deploy` and paste it. It is never printed.
3. **Merge:** CI runs on `main`, then `deploy.yml` builds, pushes and deploys. This is the first deploy.
4. **Fallback block**, run only if that deploy fails:
   1. `export TAG=<sha>`.
   2. The same `pull`, then `up -d --scale worker=1`, in `~/app`.

## Error handling
- **CI failed or wasn't a push:** `build-push` is skipped, so `deploy` is skipped too.
- **Build or push fails:** `deploy` never runs.
- **pull or up fails:** `set -e` stops the script with a non-zero exit, which fails the job.
- **Health check never passes within about 5 minutes:** `exit 1` fails the job. The new containers stay up, and the README Rollback restores the previous SHA.
- **Overlapping deploys:** `concurrency` queues them instead of running them at once.
- **Secrets:** GitHub masks them, and the workflow never echoes them.

## README Rollback
Run on the VM:

```sh
cd ~/app && export TAG=<previous-sha> && docker compose --env-file .env -f docker-compose.prod.yml pull && docker compose --env-file .env -f docker-compose.prod.yml up -d --scale worker=1
```

You can also re-run that commit's deploy run from the Actions tab.

## Acceptance criteria
1. **AC1:** the `workflow_run` trigger plus the success guard means `deploy.yml` runs, and succeeds, only after a successful CI run on `main`.
2. **AC2:** the two `build-push` steps push both images with the SHA and `latest` tags.
3. **AC3:** preparation block 6 creates `.env` with `chmod 600`, so `ls -l` shows `-rw-------`.
4. **AC4:** the `health.js` field, combined with the 5-minute health gate, means `/health` returns 200 with `"deploy":"f9-3"`.
5. **AC5:** the deploy brings up api and worker behind Caddy with the `API_KEYS` from `.env`, so `POST /jobs` returns 202.
- `/validate` runs the checks. Its test-writer updates `api/tests/health.test.js` if that test compares the exact body.
