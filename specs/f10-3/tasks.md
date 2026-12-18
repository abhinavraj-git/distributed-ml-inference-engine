# f10-3 Tasks

No task starts the server, starts or stops containers, runs curl, or writes or runs tests. The only work is reading files and editing `README.md`.

- [x] 1. Read the sources named in the design: `bench/results.csv`, `bench/results-attempt1.csv`, `specs/f8-3/review.md` (line 29), `docker-compose.yml`, `deploy/docker-compose.prod.yml`, `deploy/Caddyfile`, `.env.example`, `.github/workflows/deploy.yml`, `scripts/*`, `api/src/**`, `api/Dockerfile`, `worker/*.py`. Files: none (read only)
- [x] 2. Write the title and one-line pitch above `## Rollback`. Files: `README.md`
- [x] 3. Write `## Live`: the link https://52-66-244-193.sslip.io; `/health` is public; `/jobs` needs `X-API-Key`; no key. Files: `README.md`
- [x] 4. Write `## Architecture`: an image at docs/architecture.png with arrows 1–14 as the design gives them (4 dashed; the Sweeper inside the API box; 1 worker on the VM), the unnumbered dotted `report.js` → PostgreSQL arrow, and short notes:
  - Caddy runs only on the VM.
  - The attempt limit is `MAX_ATTEMPTS` (3 in `.env.example`).
  - The VM runs 1 worker (`--scale worker=1`).
  - Worker settings: `TORCH_THREADS=1`, `MAX_BATCH_SIZE=16`, `MAX_BATCH_WAIT_MS=50`.

  Files: `README.md`
- [x] 5. Write `## How failure recovery works`: the four recovery paths, the chaos setup from `scripts/chaos.js`, and the numbers from `specs/f8-3/review.md:29` only. Files: `README.md`
- [x] 6. Write `## Benchmarks`:
  - The table, rows A–G. Round jobs_per_sec to one decimal and p50, p95 and p99 to whole milliseconds; copy the other columns as they are.
  - One sentence saying the values are rounded and the exact values are in `bench/results.csv`.
  - `![Benchmark chart](bench/chart.png)`.
  - The machine sentence (one Apple M2 laptop, load generator on the same machine).
  - The RATE=12 first attempt sentence (`bench/results-attempt1.csv`).
  - The five-item Limits list.

  Files: `README.md`
- [x] 7. Write `## Design decisions and trade-offs`: exactly six `###` headings, each starting with a "What:" line, then why, cost and file. End the section with the bold **Accepted trade-off:** paragraph (not a heading). Files: `README.md`
- [x] 8. Write `## What I'd do next`: the four short items from the design. Files: `README.md`
- [x] 9. Write `## API examples`: `POST /jobs` and `GET /jobs/:id` with `-H "X-API-Key: $KEY"`, plus the response fields from `api/src/routes/jobs.js`. Files: `README.md`
- [x] 10. Write `## Quickstart`:
  - `cp .env.example .env`
  - `docker compose up -d --build --scale worker=3`
  - `read -rs KEY`, then `H="X-API-Key: $KEY" scripts/smoke.sh`
  - The note that migrations run on API start.
  - The line that the `.env.example` values, including the passwords, are for local use only and must be replaced on any server.

  Files: `README.md`
- [x] 11. Check that `## Rollback` is still last and unchanged. Files: `README.md`