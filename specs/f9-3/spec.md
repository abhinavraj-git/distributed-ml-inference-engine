# f9-3 Build, push, deploy with health gate and rollback

## Goal

Build and push the images, deploy once by hand, then automate the deploy with a health gate and a rollback command.

## Scope

- Print the VM and console blocks one at a time (printed, not saved), for the user to run:
  1. Change the security group's SSH rule to allow port 22 from anywhere (key login only).
  2. On the Mac, create a dedicated deploy key pair with `ssh-keygen` (ed25519, no passphrase; the private key is never printed). Add its public key to the VM's `authorized_keys`. Do not use the user's personal key.
  3. Add a 2 GB swap file on the VM.
  4. Confirm that `52-66-244-193.sslip.io` resolves to the VM.
  5. Copy `deploy/docker-compose.prod.yml` and `deploy/Caddyfile` to `~/app` on the VM.
  6. The user creates `~/app/.env` with `chmod 600`, including `DOMAIN=52-66-244-193.sslip.io`. It is never printed.
  7. If the packages are private, log the VM in to `ghcr.io`.
  8. `export TAG=<sha>`, then `docker compose --env-file .env -f docker-compose.prod.yml pull`, then `docker compose --env-file .env -f docker-compose.prod.yml up -d --scale worker=1`.
- `.github/workflows/deploy.yml`:
  - Trigger: `workflow_run` on the workflow named `CI`, branch `main`, and run only if it succeeded. Confirm the syntax in GitHub's docs.
  - `build-push` job:
    - `docker/login-action` and `docker/build-push-action`, with `GITHUB_TOKEN` and `packages: write` permission. Check their READMEs.
    - Platform `linux/amd64`.
    - Tags are the commit SHA and `latest`.
    - Images `ghcr.io/abhinavraj-git/ie-api` and `ghcr.io/abhinavraj-git/ie-worker`.
    - Read `api/Dockerfile` and `worker/Dockerfile` first, and pass every build ARG they need. The worker needs `MODEL_NAME=distilbert/distilbert-base-uncased-finetuned-sst-2-english`.
  - `deploy` job:
    - `needs: build-push`.
    - Uses a widely used SSH action.
    - Host, user, key and domain come from GitHub Secrets and are never echoed.
    - On the VM, in `~/app`: `export TAG=<sha>`, then `pull`, then `up -d --scale worker=1`, then `curl -fsS https://<domain>/health`.
    - A failed health check fails the job.
- `api/src/routes/health.js`: keep `status`, `postgres`, `redis` and `rabbitmq` exactly as they are, and add one field, `"deploy": "f9-3"`.
- `README.md`: a short Rollback section with the exact command to redeploy a previous SHA.
- Decisions already made:
  - The domain is `52-66-244-193.sslip.io`. In the workflow it comes from GitHub Secrets; on the VM it comes from `.env` as `DOMAIN`.
  - The VM has 2 GB RAM, so every `up -d` runs with `--scale worker=1`.
  - SSH uses a dedicated deploy key pair.

## Out of scope

- Any file not listed under Files. Expected exceptions:
  - `scripts/verify/f9-3.sh` and an updated health test (added by /validate's test-writer)
  - `PROGRESS.md`
  - `specs/f9-3/`
- Saving the VM and console blocks to a file.
- Printing the private key or `.env`.

## Files

- `.github/workflows/deploy.yml` (create)
- `api/src/routes/health.js` (edit: add the `deploy` field)
- `README.md` (edit: a short Rollback section)
- On the VM, not in the repo: `~/app` with `docker-compose.prod.yml`, `Caddyfile` and `.env`

## Acceptance criteria

1. The latest `deploy.yml` run on the GitHub Actions tab succeeded after CI.
2. `ie-api` and `ie-worker` appear in GHCR with the SHA and `latest` tags.
3. The output of `ssh ubuntu@$VM_IP 'ls -l ~/app/.env'` starts with `-rw-------`.
4. `curl -fsS https://52-66-244-193.sslip.io/health` returns 200 with `"deploy":"f9-3"` within about 5 minutes.
5. `curl -s -H "$CT" -H "$H" -d "$B" https://52-66-244-193.sslip.io/jobs` returns 202.
