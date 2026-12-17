# f8-1 The sweeper

## Goal

Add a sweeper in `api/src/jobs/sweeper.js` that republishes queued jobs that were never published.

## Scope

- Runs every 30 seconds.
- Selects only jobs with `status = queued`, `published_at IS NULL` and `created_at` older than 30 seconds.
- Processes a bounded number of jobs per run.
- Publishes through the existing publisher, with the same message shape and `x-attempt` 1.
- Sets `published_at` only after the broker confirms.
- Two runs never overlap.
- Logs how many jobs it republished.
- `api/src/server.js` starts the sweeper, and stops it on shutdown.

## Out of scope

- Any change not listed under Files.
- Changes to the publisher, the message shape or the schema.

## Files

- `api/src/jobs/sweeper.js` (create)
- `api/src/server.js` (edit: start it, and stop it on shutdown)

## Acceptance criteria

1. `docker compose up -d --build api`
2. `docker compose stop worker`
3. `q "INSERT INTO jobs (id, text, api_key, created_at) VALUES (gen_random_uuid(), 'sweep', 'demo-key-1', now() - interval '1 min');"`
4. `sleep 35`
5. `q "SELECT status, published_at IS NOT NULL AS pub FROM jobs WHERE text='sweep';"` shows `pub = t`.
6. After `docker compose up -d --scale worker=3`, the `sweep` job reaches `done`.
