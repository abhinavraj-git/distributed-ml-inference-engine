# f7-1 API keys and job ownership

## Goal

Add API key auth and the ownership check, and remove the dev stub.

## Scope

- Keys come from `API_KEYS`, comma-separated.
- Empty entries in `API_KEYS` are ignored.
- `API_KEYS` with no keys at all is a startup error, so auth can never switch itself off.
- A missing or unknown key returns 401 JSON.
- Set `req.apiKey` from the header.
- Plain string comparison.
- Apply the key check to the `/jobs` routes only, so unknown paths still return 404 and a later `/health` stays open.
- `GET /jobs/:id` returns 404 when the job's `api_key` differs from `req.apiKey`.
- Remove the `"dev"` stub completely and note it in `PROGRESS.md`.

## Out of scope

- Hashing keys.
- User accounts.

## Files

- `api/src/middleware/apiKey.js` (create)
- `api/src/app.js` (edit: use it, remove the stub)
- `api/src/routes/jobs.js` (edit: ownership check on GET)
- `api/src/config.js` (edit: read `API_KEYS`)
- `scripts/smoke.sh` (edit only if it does not already send `$H`)
- `PROGRESS.md` (edit: note the stub removal)

## Acceptance criteria

1. `docker compose up -d --build --scale worker=3`
2. `curl -s -o /dev/null -w '%{http_code}\n' -H "$CT" -d "$B" $API/jobs` prints `401`.
3. `hcode` prints `202` with `demo-key-1`.
4. `R=$(post); echo "$R"; ID=$(echo "$R" | jid)`, then `curl -s -o /dev/null -w '%{http_code}\n' -H 'X-API-Key: bench-key' $API/jobs/$ID` prints `404`.
5. `H='X-API-Key: demo-key-1' ./scripts/smoke.sh` prints `20/20 done`.
