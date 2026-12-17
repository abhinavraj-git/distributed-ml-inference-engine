#!/usr/bin/env bash
# Verify f8-3: scripts/chaos.js (1,000 jobs, SIGKILL a random worker every 5 s, exactly-once check).
# Acceptance criteria from specs/f8-3/spec.md. Live run: raises RATE_LIMIT_PER_MIN in .env,
# recreates api, runs the chaos script, cross-checks its numbers against Postgres and worker logs,
# then restores .env byte-for-byte and recreates api again. Never prints .env contents.
set -u

cd "$(dirname "$0")/../.."
REPO=$(pwd)

# --- CLAUDE.md Shell setup ---
API=http://localhost:3000; CT='Content-Type: application/json'; H='X-API-Key: demo-key-1'
B='{"text":"Delivery was fast and the product works great"}'
q() { docker compose exec -T postgres psql -U app -d inference -c "$1"; }
post() { curl -s -H "$CT" -H "$H" -d "$B" "$API/jobs"; }
hcode() { curl -s -o /dev/null -w '%{http_code}\n' -H "$CT" -H "$H" -d "$B" "$API/jobs"; }
jid() { node -pe 'JSON.parse(require("fs").readFileSync(0)).jobId'; }
# -----------------------------

FAIL=0
pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; FAIL=1; }

CHAOS=scripts/chaos.js
TOTAL=1000
RAISED=1000000
LOGDIR=$(mktemp -d)
ENV_BACKUP="$LOGDIR/env.backup"
ENV_TOUCHED=0

# Tuples-only psql (same db/user as q).
qa() { docker compose exec -T postgres psql -U app -d inference -v ON_ERROR_STOP=1 -tA -F '|' -c "$1"; }

cleanup() {
  if [ "$ENV_TOUCHED" = 1 ] && [ -f "$ENV_BACKUP" ]; then
    cp "$ENV_BACKUP" .env && cmp -s "$ENV_BACKUP" .env \
      && echo "AC5: restored .env byte-for-byte (RATE_LIMIT_PER_MIN back to original)" \
      || { echo "FAIL: AC5: .env restore failed; original kept at $ENV_BACKUP"; return; }
    docker compose up -d --no-deps --force-recreate api >"$LOGDIR/restore.log" 2>&1 \
      && echo "recreated api with original .env" \
      || { tail -n 20 "$LOGDIR/restore.log"; echo "FAIL: recreating api after .env restore failed"; }
  fi
  rm -rf "$LOGDIR"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# ---------- Static: chaos.js ----------
[ -f "$CHAOS" ] && pass "$CHAOS exists" || { fail "$CHAOS missing"; echo "FAILED"; exit 1; }
node --check "$CHAOS" 2>"$LOGDIR/check.err" && pass "node --check $CHAOS" \
  || { cat "$LOGDIR/check.err"; fail "$CHAOS has a syntax error"; }

# Built-ins only: every require() must be node:* or a Node core module.
BADREQ=$(grep -oE "require\(['\"][^'\"]+['\"]\)" "$CHAOS" | sed -E "s/require\(['\"]([^'\"]+)['\"]\)/\1/" \
  | while read -r m; do node -e "process.exit(require('module').isBuiltin('$m')?0:1)" || echo "$m"; done)
[ -z "$BADREQ" ] && pass "$CHAOS requires only Node built-ins" || fail "$CHAOS requires non-built-ins: $BADREQ"
grep -qE '\bimport\b.*\bfrom\b' "$CHAOS" && fail "$CHAOS uses ESM import" || pass "$CHAOS has no ESM imports"

# No npm dependency changes on this branch.
if git diff --name-only main...HEAD -- '*package.json' '*package-lock.json' | grep -q . \
  || git status --porcelain -- '*package.json' '*package-lock.json' | grep -q .; then
  fail "package.json / package-lock.json changed on this branch"
else
  pass "no package.json / package-lock.json changes"
fi

# ---------- Negative: no $H -> exit 1 before touching anything ----------
OUT=$(env -u H node "$CHAOS" 2>&1); RC=$?
[ "$RC" -eq 1 ] && echo "$OUT" | grep -q 'H is not set' && pass "chaos.js without \$H exits 1 ('$OUT')" \
  || fail "chaos.js without \$H -> exit $RC, output '$OUT'"
OUT=$(H='no-colon-here' node "$CHAOS" 2>&1); RC=$?
[ "$RC" -eq 1 ] && pass "chaos.js with malformed \$H exits 1 ('$OUT')" || fail "chaos.js malformed \$H -> exit $RC"

# ---------- Precondition: port 3000 free or held by the compose api ----------
if lsof -ti tcp:3000 -sTCP:LISTEN >/dev/null 2>&1; then
  if ! docker compose port api 3000 >/dev/null 2>&1; then
    echo "FAIL: port 3000 is held by something other than the compose api; stop it first (lsof -i :3000)"
    exit 1
  fi
fi

# ---------- AC1: raise RATE_LIMIT_PER_MIN in .env and recreate api ----------
[ -f .env ] || { fail ".env missing"; echo "FAILED"; exit 1; }
cp .env "$ENV_BACKUP" || { fail "could not back up .env"; echo "FAILED"; exit 1; }
ENV_TOUCHED=1
awk -v v="$RAISED" '
  /^RATE_LIMIT_PER_MIN=/ { print "RATE_LIMIT_PER_MIN=" v; done = 1; next }
  { print }
  END { if (!done) print "RATE_LIMIT_PER_MIN=" v }
' "$ENV_BACKUP" >"$LOGDIR/env.new" && cp "$LOGDIR/env.new" .env
grep -qx "RATE_LIMIT_PER_MIN=$RAISED" .env && pass "AC1: RATE_LIMIT_PER_MIN raised in .env" \
  || fail "AC1: RATE_LIMIT_PER_MIN not raised in .env"

# ---------- AC2: up --build --scale worker=3 (api recreated with new .env) ----------
if docker compose up -d --build --scale worker=3 >"$LOGDIR/up.log" 2>&1 \
  && docker compose up -d --no-deps --force-recreate api >>"$LOGDIR/up.log" 2>&1; then
  pass "AC2: docker compose up -d --build --scale worker=3 (api recreated)"
else
  tail -n 40 "$LOGDIR/up.log"; fail "AC2: docker compose up failed"
  echo "FAILED"; exit 1
fi

docker compose exec -T api sh -c "[ \"\$RATE_LIMIT_PER_MIN\" = $RAISED ]" 2>/dev/null \
  && pass "AC1: api container sees raised RATE_LIMIT_PER_MIN" || fail "AC1: api container does not see raised RATE_LIMIT_PER_MIN"

# Wait for 3 consumers on inference.jobs (model load can take a while).
CONS=""; i=0
while [ "$i" -lt 36 ]; do
  CONS=$(docker compose exec -T rabbitmq rabbitmqctl list_queues -q name consumers 2>/dev/null \
    | awk '$1 == "inference.jobs" { print $2 }')
  [ "$CONS" = 3 ] && break
  sleep 5; i=$((i + 1))
done
[ "$CONS" = 3 ] && pass "AC2: inference.jobs has 3 consumers" || fail "AC2: inference.jobs has '${CONS}' consumers, want 3"

# Wait for the api to accept jobs.
i=0; code=000
while [ "$i" -lt 30 ]; do
  code=$(hcode); [ "$code" = 202 ] && break
  sleep 2; i=$((i + 1))
done
[ "$code" = 202 ] && pass "api accepts POST /jobs (202)" || { fail "api POST /jobs -> $code"; echo "FAILED"; exit 1; }

# Whole-table snapshot before the run (for AC4 delta check). Wait for the probe job(s) above to settle first.
i=0
while [ "$i" -lt 60 ]; do
  P=$(qa "SELECT count(*) FROM jobs WHERE status IN ('queued','processing');" | tr -d '[:space:]')
  [ "$P" = 0 ] && break
  sleep 2; i=$((i + 1))
done
before() { qa "SELECT count(*) FROM jobs WHERE status = '$1';" | tr -d '[:space:]'; }
B_DONE=$(before done); B_FAILED=$(before failed)

# ---------- AC3: chaos run ----------
H='X-API-Key: demo-key-1' node "$CHAOS" 2>&1 | tee "$LOGDIR/chaos.out"
RC=${PIPESTATUS[0]}
echo "exit=$RC"
OUT=$(cat "$LOGDIR/chaos.out")

val() { echo "$OUT" | sed -nE "s/^$1: (.*)\$/\1/p" | tail -n1; }
START=$(val 'start \(db clock\)')
DONE_LINE=$(val done)
FAILED=$(val failed)
TWICE=$(val 'written twice')
ZERO=$(val 'written zero')
ATTEMPTS=$(val 'SUM\(attempts\)')

[ "$DONE_LINE" = "$TOTAL/$TOTAL" ] && pass "AC3: prints done: $TOTAL/$TOTAL" || fail "AC3: done line '$DONE_LINE'"
[ "$FAILED" = 0 ] && pass "AC3: prints failed: 0" || fail "AC3: failed '$FAILED'"
[ "$TWICE" = 0 ] && pass "AC3: prints written twice: 0" || fail "AC3: written twice '$TWICE'"
[ "$ZERO" = 0 ] && pass "prints written zero: 0" || fail "written zero '$ZERO'"
if echo "$ATTEMPTS" | grep -qE '^[0-9]+$' && [ "$ATTEMPTS" -gt "$TOTAL" ]; then
  pass "AC3: SUM(attempts) $ATTEMPTS > $TOTAL"
else
  fail "AC3: SUM(attempts) '$ATTEMPTS' not > $TOTAL"
fi
[ "$RC" -eq 0 ] && pass "AC3: exit=0" || fail "AC3: exit=$RC"
echo "$OUT" | grep -qx 'timed out' && fail "chaos run timed out" || pass "chaos run did not time out"

KILLS=$(echo "$OUT" | grep -cE '^killed [0-9a-f]{12}$')
[ "$KILLS" -ge 1 ] && pass "chaos killed workers $KILLS times" || fail "chaos killed no workers"
echo "$OUT" | grep -q 'chaos tick failed' && fail "a chaos tick failed" || pass "no chaos tick failed"

# ---------- AC4: psql agrees ----------
q 'SELECT status, count(*) FROM jobs GROUP BY status;'

A_DONE=$(before done); A_FAILED=$(before failed)
[ $((A_DONE - B_DONE)) -eq "$TOTAL" ] && pass "AC4: whole-table done grew by $TOTAL" \
  || fail "AC4: whole-table done grew by $((A_DONE - B_DONE)), want $TOTAL"
[ "$A_FAILED" -eq "$B_FAILED" ] && pass "AC4: whole-table failed unchanged" \
  || fail "AC4: whole-table failed grew by $((A_FAILED - B_FAILED))"

if [ -n "$START" ]; then
  W="created_at > '$START'::timestamptz"
  ROWS=$(qa "SELECT status, count(*) FROM jobs WHERE $W GROUP BY status ORDER BY status;")
  echo "since start: $(echo "$ROWS" | tr '\n' ' ')"
  [ "$ROWS" = "done|$TOTAL" ] && pass "AC4: jobs since start are exactly done|$TOTAL" \
    || fail "AC4: jobs since start: '$(echo "$ROWS" | tr '\n' ' ')'"
  DB_ATT=$(qa "SELECT COALESCE(SUM(attempts), 0) FROM jobs WHERE $W;" | tr -d '[:space:]')
  [ "$DB_ATT" = "$ATTEMPTS" ] && pass "AC4: SUM(attempts) matches psql ($DB_ATT)" \
    || fail "AC4: SUM(attempts) printed '$ATTEMPTS', psql '$DB_ATT'"
  NORES=$(qa "SELECT count(*) FROM jobs WHERE $W AND status = 'done' AND (label IS NULL OR score IS NULL OR completed_at IS NULL);" | tr -d '[:space:]')
  [ "$NORES" = 0 ] && pass "every done job since start has label, score and completed_at" \
    || fail "$NORES done jobs since start lack label/score/completed_at"

  # Independent written-once check from worker logs.
  qa "SELECT id FROM jobs WHERE $W;" | tr -d ' \r' | grep -E '^[0-9a-f-]{36}$' >"$LOGDIR/ids"
  docker compose logs --no-color --no-log-prefix worker 2>/dev/null \
    | grep -oE 'result_written job_id=[0-9a-f-]{36}' | sed 's/.*=//' >"$LOGDIR/written"
  read -r L_ONCE L_TWICE L_ZERO < <(awk '
    NR == FNR { ids[$1] = 0; next }
    ($1 in ids) { ids[$1]++ }
    END { for (k in ids) { if (ids[k] == 1) o++; else if (ids[k] > 1) t++; else z++ }
          print o + 0, t + 0, z + 0 }' "$LOGDIR/ids" "$LOGDIR/written")
  [ "$L_ONCE" = "$TOTAL" ] && [ "$L_TWICE" = 0 ] && [ "$L_ZERO" = 0 ] \
    && pass "logs: every one of $TOTAL jobs has exactly one result_written line" \
    || fail "logs: once=$L_ONCE twice=$L_TWICE zero=$L_ZERO"
else
  fail "chaos.js printed no 'start (db clock)' line"
fi

# Workers restored to 3 after the run.
NW=$(docker compose ps --format '{{.Service}} {{.State}}' 2>/dev/null | grep -cE '^worker running$')
[ "$NW" -eq 3 ] && pass "3 workers running after chaos run" || fail "$NW workers running after chaos run, want 3"

# AC5 (restore RATE_LIMIT_PER_MIN) runs in the EXIT trap.
if [ "$FAIL" = 0 ]; then echo "ALL PASS"; else echo "FAILED"; fi
exit "$FAIL"
