#!/usr/bin/env bash
# Verify f5-2: Compose services (api, worker) and scripts/smoke.sh.
# Acceptance criteria from specs/f5-2/spec.md; checks from specs/f5-2/design.md (Verification).
# Never runs `docker compose config` without -q and never prints .env contents.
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

DC=docker-compose.yml
SMOKE=scripts/smoke.sh
LOGDIR=$(mktemp -d)
trap 'rm -rf "$LOGDIR"' EXIT

# Print the block of a top-level service (lines under "  NAME:" until the next 2-space key).
svc_block() {
  awk -v name="$1" '
    $0 ~ "^  " name ":[[:space:]]*$" { inb = 1; next }
    inb && /^  [^ #]/ { exit }
    inb && /^[^ #]/ { exit }
    inb { print }
  ' "$DC"
}
# Print the x-app-env anchor block.
anchor_block() {
  awk '
    /^x-app-env:[[:space:]]*&app-env[[:space:]]*$/ { inb = 1; next }
    inb && /^[^ #]/ { exit }
    inb { print }
  ' "$DC"
}

# ---------- Static: compose file ----------
if docker compose config -q >"$LOGDIR/cfg.log" 2>&1; then
  pass "docker compose config -q"
else
  fail "docker compose config -q failed"
fi

if grep -n 'change-me' "$DC"; then
  fail "docker-compose.yml contains literal password change-me"
else
  pass "no literal passwords (change-me) in docker-compose.yml"
fi

# No literal credentials in any URL: user:pass parts must be ${VAR} references.
BADURL=$(grep -nE '[a-z+]+://[^$@[:space:]]*:[^$@[:space:]]+@' "$DC" || true)
[ -z "$BADURL" ] && pass "no URL in docker-compose.yml embeds a literal user:password" \
  || fail "URL with literal credentials in docker-compose.yml (line numbers: $(echo "$BADURL" | cut -d: -f1 | tr '\n' ' '))"

# Secret values from .env must not appear in docker-compose.yml (values never printed).
if [ -f .env ]; then
  envval() { grep -E "^$1=" .env | tail -n1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//'; }
  LEAK=0
  for k in POSTGRES_PASSWORD RABBITMQ_DEFAULT_PASS; do
    v=$(envval "$k")
    if [ -n "$v" ] && grep -qF -- "$v" "$DC"; then LEAK=1; fi
  done
  [ "$LEAK" = 0 ] && pass "no .env password value appears in docker-compose.yml" \
    || fail "a .env password value appears in docker-compose.yml (value not shown)"
fi

AB=$(anchor_block)
if [ -n "$AB" ]; then pass "x-app-env: &app-env anchor present"; else fail "x-app-env: &app-env anchor missing"; fi
echo "$AB" | grep -qE '^\s+DATABASE_URL:\s*postgresql://\$\{POSTGRES_USER[:}].*:\$\{POSTGRES_PASSWORD[:}].*@postgres:5432/\$\{POSTGRES_DB[:}]' \
  && pass "anchor DATABASE_URL uses \${POSTGRES_*} and host postgres" || fail "anchor DATABASE_URL wrong"
echo "$AB" | grep -qE '^\s+RABBITMQ_URL:\s*amqp://\$\{RABBITMQ_DEFAULT_USER[:}].*:\$\{RABBITMQ_DEFAULT_PASS[:}].*@rabbitmq:5672' \
  && pass "anchor RABBITMQ_URL uses \${RABBITMQ_DEFAULT_*} and host rabbitmq" || fail "anchor RABBITMQ_URL wrong"
echo "$AB" | grep -qE '^\s+REDIS_URL:\s*redis://redis:6379\s*$' \
  && pass "anchor REDIS_URL is redis://redis:6379" || fail "anchor REDIS_URL wrong"

check_service() {
  local s=$1 blk
  blk=$(svc_block "$s")
  if [ -z "$blk" ]; then fail "$s service missing"; return; fi
  pass "$s service present"
  echo "$blk" | grep -qE "^\s+build:\s*\./$s/?\s*$" && pass "$s: build ./$s" || fail "$s: build is not ./$s"
  echo "$blk" | grep -qE '^\s+env_file:\s*\.env\s*$' && pass "$s: env_file .env" || fail "$s: env_file .env missing"
  echo "$blk" | grep -qE '^\s+environment:\s*\*app-env\s*$' && pass "$s: environment *app-env" || fail "$s: environment is not *app-env"
  echo "$blk" | grep -qE '^\s+restart:\s*"?unless-stopped"?\s*$' && pass "$s: restart unless-stopped" || fail "$s: restart is not unless-stopped"
  local dep
  dep=$(echo "$blk" | awk '/^    depends_on:/ { d = 1; next } d && /^    [^ ]/ { exit } d { print }')
  for t in postgres rabbitmq; do
    if echo "$dep" | awk -v t="$t" '
        $0 ~ "^      " t ":[[:space:]]*$" { f = 1; next }
        f && /^      [^ ]/ { exit }
        f && /condition:[[:space:]]*service_healthy/ { ok = 1 }
        END { exit !ok }'; then
      pass "$s: depends_on $t service_healthy"
    else
      fail "$s: depends_on $t service_healthy missing"
    fi
  done
}
check_service api
check_service worker

svc_block api | grep -qE '^\s+-\s*"?3000:3000"?\s*$' && pass "api: publishes 3000:3000" || fail "api: does not publish 3000:3000"

WB=$(svc_block worker)
echo "$WB" | grep -qE '^\s+container_name:' && fail "worker has container_name" || pass "worker has no container_name"
echo "$WB" | grep -qE '^\s+replicas:' && fail "worker has replicas" || pass "worker has no replicas"
echo "$WB" | grep -qE '^\s+deploy:' && fail "worker has deploy block" || pass "worker has no deploy block"
echo "$WB" | grep -qE '^\s+ports:' && fail "worker publishes ports" || pass "worker has no ports"

# ---------- Static: smoke.sh ----------
[ -f "$SMOKE" ] && pass "$SMOKE exists" || fail "$SMOKE missing"
[ -x "$SMOKE" ] && pass "$SMOKE is executable" || fail "$SMOKE is not executable"
grep -nE '\bjq\b' "$SMOKE" && fail "$SMOKE uses jq" || pass "$SMOKE contains no jq"
/bin/bash -n "$SMOKE" 2>"$LOGDIR/n.err" && pass "$SMOKE parses with /bin/bash ($(/bin/bash -c 'echo $BASH_VERSION'))" \
  || { cat "$LOGDIR/n.err"; fail "$SMOKE syntax error under /bin/bash"; }
grep -qE -- '--max-time' "$SMOKE" && pass "$SMOKE curl calls use --max-time" || fail "$SMOKE has no --max-time"
grep -qE '^\s*API=\$\{API:-http://localhost:3000\}' "$SMOKE" && pass "$SMOKE API defaults to http://localhost:3000" \
  || fail "$SMOKE API default missing"

# ---------- Precondition: port 3000 free or held by the compose api ----------
# Never kill anything: if another process listens on :3000, report and stop.
if lsof -ti tcp:3000 -sTCP:LISTEN >/dev/null 2>&1; then
  if ! docker compose port api 3000 >/dev/null 2>&1; then
    echo "FAIL: port 3000 is held by something other than the compose api; stop it first (lsof -i :3000)"
    exit 1
  fi
fi

# ---------- AC1: up --build --scale worker=3 ----------
if docker compose up -d --build --scale worker=3 >"$LOGDIR/up.log" 2>&1; then
  pass "AC1: docker compose up -d --build --scale worker=3"
else
  tail -n 40 "$LOGDIR/up.log"; fail "AC1: docker compose up -d --build --scale worker=3"
  echo "FAILED"; exit 1
fi

# ---------- AC2: ps lists api, 3 workers, postgres, redis, rabbitmq ----------
sleep 5
docker compose ps
PS=$(docker compose ps --format '{{.Service}} {{.State}}' 2>/dev/null)
for s in api postgres redis rabbitmq; do
  n=$(echo "$PS" | grep -cE "^$s running$")
  [ "$n" -eq 1 ] && pass "AC2: $s running" || fail "AC2: $s not running (count $n)"
done
nw=$(echo "$PS" | grep -cE '^worker running$')
[ "$nw" -eq 3 ] && pass "AC2: 3 worker containers running" || fail "AC2: $nw worker containers running, want 3"

# ---------- Container env uses service-name URLs (values not printed) ----------
for s in api worker; do
  R=$(docker compose exec -T "$s" sh -c '
    case "$DATABASE_URL" in postgresql://*@postgres:5432/*) echo DB_OK;; esac
    case "$RABBITMQ_URL" in amqp://*@rabbitmq:5672*) echo MQ_OK;; esac
    [ "$REDIS_URL" = redis://redis:6379 ] && echo REDIS_OK
    true' 2>/dev/null)
  for k in DB MQ REDIS; do
    echo "$R" | grep -qx "${k}_OK" && pass "$s: ${k} URL uses service name" || fail "$s: ${k} URL does not use service name"
  done
done

# ---------- AC3: 3 consumers on inference.jobs (wait up to ~90 s) ----------
CONS=""
i=0
while [ "$i" -lt 18 ]; do
  CONS=$(docker compose exec -T rabbitmq rabbitmqctl list_queues -q name consumers 2>/dev/null \
    | awk '$1 == "inference.jobs" { print $2 }')
  [ "$CONS" = 3 ] && break
  sleep 5; i=$((i + 1))
done
docker compose exec -T rabbitmq rabbitmqctl list_queues name consumers 2>/dev/null
[ "$CONS" = 3 ] && pass "AC3: inference.jobs has 3 consumers" || fail "AC3: inference.jobs has '${CONS}' consumers, want 3"

# ---------- API reachable ----------
i=0; code=000
while [ "$i" -lt 30 ]; do
  code=$(hcode); [ "$code" = 202 ] || [ "$code" = 201 ] || [ "$code" = 200 ] && break
  sleep 2; i=$((i + 1))
done
echo "POST /jobs -> $code"

# ---------- AC4: smoke.sh 20/20 done, exit 0 (macOS /bin/bash 3.2) ----------
OUT=$(H='X-API-Key: demo-key-1' /bin/bash "$SMOKE"); RC=$?
echo "$OUT"; echo "exit=$RC"
[ "$OUT" = "20/20 done" ] && pass "AC4: /bin/bash smoke.sh prints exactly '20/20 done'" || fail "AC4: smoke.sh printed '$OUT'"
[ "$RC" -eq 0 ] && pass "AC4: /bin/bash smoke.sh exits 0" || fail "AC4: smoke.sh exit $RC"

OUT=$(H='X-API-Key: demo-key-1' ./"$SMOKE"); RC=$?
echo "$OUT"; echo "exit=$RC"
[ "$OUT" = "20/20 done" ] && [ "$RC" -eq 0 ] && pass "AC4: ./scripts/smoke.sh -> 20/20 done, exit 0" \
  || fail "AC4: ./scripts/smoke.sh -> '$OUT', exit $RC"

# ---------- smoke.sh negative paths ----------
OUT=$(env -u H API=http://127.0.0.1:1 /bin/bash "$SMOKE"); RC=$?
[ "$OUT" = "0/20 done" ] && [ "$RC" -eq 1 ] && pass "smoke.sh with API down -> 0/20 done, exit 1" \
  || fail "smoke.sh with API down -> '$OUT', exit $RC"

# Without H the header array is empty; bash 3.2 + set -u must not abort (no "unbound variable").
OUT=$(env -u H /bin/bash "$SMOKE" 2>"$LOGDIR/noh.err"); RC=$?
if grep -q 'unbound variable' "$LOGDIR/noh.err"; then
  fail "smoke.sh without H: unbound variable under /bin/bash set -u"
elif echo "$OUT" | grep -qxE '[0-9]+/20 done' \
  && { { [ "$OUT" = "20/20 done" ] && [ "$RC" -eq 0 ]; } || { [ "$OUT" != "20/20 done" ] && [ "$RC" -eq 1 ]; }; }; then
  pass "smoke.sh without H runs under /bin/bash set -u -> '$OUT', exit $RC"
else
  fail "smoke.sh without H -> '$OUT', exit $RC"
fi

if [ "$FAIL" = 0 ]; then echo "ALL PASS"; else echo "FAILED"; fi
exit "$FAIL"
