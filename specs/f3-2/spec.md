# f3-2 GET /jobs/:id

## Goal

Implement `GET /jobs/:id` with the roadmap's response shape.

## Scope

- Return the job as `{ jobId, status, result, attempts, createdAt, completedAt }`.
- `result` is `{ label, score }`, or `null` when there is no result.
- An unknown id returns 404.
- A malformed id (not a UUID) returns 404, never 500. It is rejected before Prisma is called.

## Out of scope

- Ownership check (whether the job belongs to the caller's API key).

## Files

- `api/src/routes/jobs.js` (edit)

## Acceptance criteria

1. After `R=$(post); echo "$R"; ID=$(echo "$R" | jid)`, running `curl -s $API/jobs/$ID` returns the job with `status` `queued` and `result` `null`.
2. `curl -s -o /dev/null -w '%{http_code}\n' $API/jobs/not-a-real-id` prints `404`.
