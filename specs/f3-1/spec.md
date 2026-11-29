# f3-1 POST /jobs: write first, then publish

## Goal

Implement `POST /jobs`: validate the body, insert the job, publish it, set `published_at`, and return 202. Use plain JavaScript and CommonJS (`require`) on Node.js 24, with no TypeScript.

## Scope

- Install `zod` as a runtime dependency. Check the installed Zod major version's docs for object schemas and `safeParse`.
- Body `{text}` must be a string of 1 to 2000 characters. Any other body returns 400 JSON `{error}` through the existing error handler.
- Use the shared Prisma client from `api/src/db.js` and the publisher from `api/src/queue/publisher.js`. Do not create a second client or connection.
- Order of operations:
  1. Insert the job with status `queued` and `api_key = req.apiKey`.
  2. Publish `{jobId, text}`.
  3. Set `published_at`.
  4. Respond 202 `{jobId, status: "queued"}`.
- If the insert fails, nothing is published and the error goes to the error handler.
- If publishing or the `published_at` update throws, log the error with the jobId (never the connection URL) and still return 202, never 500. `published_at` stays NULL.
- Add a temporary `req.apiKey = "dev"` stub in one place in `app.js`.
- `server.js` calls `publisher.init()` before `listen`. If `init` throws, log the error without the URL and exit 1.
- Record the dev stub in `PROGRESS.md`.

## Out of scope

- `GET /jobs/:id`
- API key auth
- Rate limiting
- Queue-depth check
- The sweeper
- Graceful shutdown
- Any runtime dependency besides `zod`. Jest and Supertest are already devDependencies.

## Files

- `api/src/routes/jobs.js` (create)
- `api/src/app.js` (edit: mount the router and add the temporary `req.apiKey = "dev"` stub in one place)
- `api/src/server.js` (edit: call `publisher.init()` before `listen`; if `init` throws, log it without the URL and exit 1)
- `api/package.json` (edit: add `zod`)
- `PROGRESS.md` (edit: note the dev stub)

## Acceptance criteria

Only `/validate` runs these checks. First check that `lsof -nP -iTCP:3000 -sTCP:LISTEN` prints nothing. Start the server from `api/` with `node --env-file=../.env src/server.js` in the background, and stop it afterwards.

1. Purge `inference.jobs`.
2. Make one request: `R=$(post)`. `echo "$R"` shows a jobId and status `queued`. Then `ID=$(echo "$R" | jid)`.
3. `curl -s -o /dev/null -w '%{http_code}\n' -H "$CT" -d '{"text":""}' $API/jobs` prints `400`.
4. A 2001-character `text` also prints `400`.
5. `q "SELECT status, published_at IS NOT NULL AS published FROM jobs WHERE id='$ID';"` shows `queued` and `t`.
6. `docker compose exec rabbitmq rabbitmqctl list_queues name messages` shows 1 message in `inference.jobs`.
7. A Jest test with the publisher's `publish` mocked to reject gets 202 and a row with `published_at` NULL.
8. Tests delete the rows they create and purge `inference.jobs`. Tests that need RabbitMQ or Postgres are skipped when `RABBITMQ_URL` or `DATABASE_URL` is unset.
