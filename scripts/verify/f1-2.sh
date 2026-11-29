#!/usr/bin/env bash
# Verify f1-2: infrastructure containers (Postgres, Redis, RabbitMQ).
# Acceptance criteria from specs/f1-2/spec.md.
set -u

cd "$(dirname "$0")/../.."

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

ENV_FILE=.env
[ -f "$ENV_FILE" ] || { echo "FAIL: .env not found"; exit 1; }
envval() { grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2-; }
RMQ_USER=$(envval RABBITMQ_DEFAULT_USER)
RMQ_PASS=$(envval RABBITMQ_DEFAULT_PASS)

# Static checks on the compose file.
if docker compose config --quiet; then pass "docker compose config is valid"; else fail "docker compose config invalid"; fi
for s in postgres redis rabbitmq; do
  if docker compose config --services | grep -qx "$s"; then pass "service $s defined"; else fail "service $s missing"; fi
done
if [ "$(docker compose config --services | wc -l | tr -d ' ')" = 3 ]; then pass "exactly 3 services"; else fail "expected exactly 3 services"; fi
if grep -qE '^\s*(container_name|env_file):' docker-compose.yml; then fail "container_name/env_file present"; else pass "no container_name/env_file"; fi
for img in 'postgres:16' 'redis:7' 'rabbitmq:3-management'; do
  if grep -qE "image:\s*$img\s*$" docker-compose.yml; then pass "image $img"; else fail "image $img missing"; fi
done
for p in 5432 6379 5672 15672; do
  if grep -qE "\"127\.0\.0\.1:$p:$p\"" docker-compose.yml; then pass "port $p bound to 127.0.0.1"; else fail "port $p not bound to 127.0.0.1"; fi
done
if docker compose config --volumes | grep -qx pgdata && docker compose config --volumes | grep -qx rabbitmq-data; then
  pass "named volumes pgdata and rabbitmq-data"
else
  fail "named volumes missing"
fi

# Bring the stack up.
docker compose up -d || { echo "FAIL: docker compose up -d"; exit 1; }

# AC1: all three healthy (wait up to 120s).
healthy=0
for _ in $(seq 1 60); do
  ok=1
  for s in postgres redis rabbitmq; do
    cid=$(docker compose ps -q "$s")
    st=$(docker inspect -f '{{.State.Health.Status}}' "$cid" 2>/dev/null || echo none)
    [ "$st" = healthy ] || ok=0
  done
  [ $ok = 1 ] && { healthy=1; break; }
  sleep 2
done
docker compose ps
if [ $healthy = 1 ]; then pass "AC1 all three services healthy"; else fail "AC1 not all services healthy"; fi

# AC2: redis-cli ping prints PONG.
out=$(docker compose exec -T redis redis-cli ping | tr -d '\r')
if [ "$out" = PONG ]; then pass "AC2 redis-cli ping -> PONG"; else fail "AC2 redis-cli ping -> '$out'"; fi

# AC3: rabbitmq-diagnostics ping succeeds.
if docker compose exec -T rabbitmq rabbitmq-diagnostics ping >/dev/null; then pass "AC3 rabbitmq-diagnostics ping"; else fail "AC3 rabbitmq-diagnostics ping"; fi

# AC4: q 'SELECT 1;' returns one row with 1.
out=$(q 'SELECT 1;')
echo "$out"
if echo "$out" | grep -qE '^\s*1\s*$' && echo "$out" | grep -q '(1 row)'; then pass "AC4 SELECT 1 returns 1"; else fail "AC4 SELECT 1"; fi

# AC5: management UI accepts the .env user, and rejects a wrong password.
code=$(curl -s -o /dev/null -w '%{http_code}' -u "$RMQ_USER:$RMQ_PASS" http://localhost:15672/api/whoami)
if [ "$code" = 200 ]; then pass "AC5 management API accepts .env user"; else fail "AC5 management API returned $code"; fi
code=$(curl -s -o /dev/null -w '%{http_code}' -u "$RMQ_USER:wrong-password-x" http://localhost:15672/api/whoami)
if [ "$code" = 401 ]; then pass "AC5 management API rejects wrong password"; else fail "AC5 wrong password returned $code"; fi
code=$(curl -s -o /dev/null -w '%{http_code}' http://localhost:15672/)
if [ "$code" = 200 ]; then pass "AC5 management UI page served"; else fail "AC5 UI page returned $code"; fi

if [ $FAIL = 0 ]; then echo "f1-2: ALL PASS"; else echo "f1-2: FAILURES"; fi
exit $FAIL
