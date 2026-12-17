#!/usr/bin/env bash
# Verify f9-2: deploy/docker-compose.prod.yml and deploy/Caddyfile.
# Acceptance criteria from specs/f9-2/spec.md.
# AC1 needs VM_IP (export VM_IP=<vm-public-ip>); set SKIP_SSH=1 to skip it explicitly.
# Only `docker compose config --quiet` is used; .env values are never printed.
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

PROD=deploy/docker-compose.prod.yml
CADDY=deploy/Caddyfile
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

[ -f "$PROD" ] && pass "$PROD exists" || { fail "$PROD missing"; echo "FAILED"; exit 1; }
[ -f "$CADDY" ] && pass "$CADDY exists" || fail "$CADDY missing"
[ -f .env ] || { fail ".env missing"; echo "FAILED"; exit 1; }

# Print the block of top-level service $2 from compose file $1 (lines under "  name:" until next 2-space key).
svc_block() {
  awk -v s="  $2:" '
    /^services:/ {in_s=1; next}
    in_s && /^[^ #]/ {in_s=0}
    in_s && $0 == s {grab=1; next}
    in_s && grab && /^  [^ #]/ {grab=0}
    grab {print}
  ' "$1"
}

# ---------- AC1: Docker on the VM ----------
if [ -n "${VM_IP:-}" ]; then
  if out=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "ubuntu@$VM_IP" 'docker --version && docker compose version' 2>&1); then
    echo "$out"
    echo "$out" | grep -q '^Docker version' && pass "AC1: docker --version on VM" || fail "AC1: docker --version output missing"
    echo "$out" | grep -q 'Docker Compose version' && pass "AC1: docker compose version on VM" || fail "AC1: docker compose version output missing"
  else
    echo "$out"; fail "AC1: ssh ubuntu@\$VM_IP docker check failed"
  fi
elif [ "${SKIP_SSH:-0}" = 1 ]; then
  echo "SKIP: AC1 (SKIP_SSH=1; VM_IP not set)"
else
  fail "AC1: VM_IP not set (export VM_IP=<ip>, or SKIP_SSH=1 to skip)"
fi

# ---------- AC2: config --quiet ----------
if docker compose --env-file .env -f "$PROD" config --quiet 2>"$TMP/cfg.err" && echo ok >"$TMP/cfg.out"; then
  [ "$(cat "$TMP/cfg.out")" = ok ] && pass "AC2: config --quiet && echo ok prints ok"
else
  cat "$TMP/cfg.err"; fail "AC2: docker compose config --quiet failed"
fi
other_warn=$(grep -i 'warn' "$TMP/cfg.err" | grep -v -E '\\?"(TAG|DOMAIN)\\?" variable is not set' || true)
[ -z "$other_warn" ] && pass "AC2: only TAG/DOMAIN warnings (if any)" || { echo "$other_warn"; fail "AC2: unexpected config warnings"; }

# A missing secret fails config and names the variable.
grep -v '^API_KEYS=' .env >"$TMP/env.noapikeys"
if env -u API_KEYS docker compose --env-file "$TMP/env.noapikeys" -f "$PROD" config --quiet >/dev/null 2>"$TMP/miss.err"; then
  fail "config --quiet succeeds without API_KEYS"
else
  grep -q 'API_KEYS must be set in .env' "$TMP/miss.err" && pass "missing API_KEYS fails config and names it" \
    || fail "missing API_KEYS error does not name the variable"
fi

# ---------- AC3: ports only under caddy ----------
echo "--- grep -n -A2 'ports' $PROD"
grep -n -A2 'ports' "$PROD"
ports_lines=$(grep -c 'ports' "$PROD")
[ "$ports_lines" = 1 ] && pass "AC3: exactly one 'ports' occurrence" || fail "AC3: 'ports' appears $ports_lines times (expected 1)"
for s in postgres redis rabbitmq api worker; do
  svc_block "$PROD" "$s" | grep -q 'ports' && fail "AC3: $s has ports" || pass "AC3: $s publishes no ports"
done
cb=$(svc_block "$PROD" caddy)
echo "$cb" | grep -q '^    ports:' && pass "AC3: caddy has ports" || fail "AC3: caddy has no ports key"
echo "$cb" | grep -q '"80:80"' && echo "$cb" | grep -q '"443:443"' && pass "caddy publishes 80:80 and 443:443" \
  || fail "caddy ports are not 80:80 and 443:443"
echo "$cb" | grep -E '^      - "[0-9]' | grep -v -E '"(80:80|443:443)"' | grep -q . && fail "caddy publishes extra ports" || pass "caddy publishes only 80 and 443"
grep -q -E '1567[0-9]|5672:|5432:|6379:|3000:' "$PROD" && fail "a backing-service port mapping is present" || pass "no 5432/6379/5672/15672/3000 mappings"

# ---------- Spec details ----------
grep -n 'build:' "$PROD" && fail "build: key present" || pass "no build: keys"

th=$(grep -n 'TEST_HOOKS' "$PROD" | grep -v '^[0-9]*:#')
echo "$th"
[ "$(echo "$th" | wc -l | tr -d ' ')" = 1 ] && echo "$th" | grep -q 'TEST_HOOKS: "0"$' && pass 'TEST_HOOKS is only the literal "0"' \
  || fail 'TEST_HOOKS is not only the literal "0"'
grep -q 'TEST_HOOKS.*\$' "$PROD" && fail "TEST_HOOKS is interpolated" || true

svc_block "$PROD" api | grep -q '^    image: ghcr.io/abhinavraj-git/ie-api:\${TAG}$' && pass "api image ghcr.io/abhinavraj-git/ie-api:\${TAG}" || fail "api image wrong"
svc_block "$PROD" worker | grep -q '^    image: ghcr.io/abhinavraj-git/ie-worker:\${TAG}$' && pass "worker image ghcr.io/abhinavraj-git/ie-worker:\${TAG}" || fail "worker image wrong"
svc_block "$PROD" caddy | grep -q '^    image: caddy:2$' && pass "caddy image caddy:2" || fail "caddy image wrong"

for s in postgres redis rabbitmq api worker caddy; do
  blk=$(svc_block "$PROD" "$s")
  [ -n "$blk" ] || { fail "service $s missing"; continue; }
  echo "$blk" | grep -q '^    restart: unless-stopped$' && pass "$s restart: unless-stopped" || fail "$s missing restart: unless-stopped"
  echo "$blk" | grep -q 'container_name' && fail "$s has container_name" || true
done
check_mem() { svc_block "$PROD" "$1" | grep -q "^          memory: $2\$" && pass "$1 memory limit $2" || fail "$1 memory limit not $2"; }
check_mem postgres 512m; check_mem redis 128m; check_mem rabbitmq 512m
check_mem api 384m; check_mem worker 900m; check_mem caddy 128m
svc_block "$PROD" worker | grep -q '^      replicas: 2$' && pass "worker replicas: 2" || fail "worker replicas not 2"

svcs=$(awk '/^services:/{s=1;next} s&&/^[^ #]/{s=0} s&&/^  [a-z][a-z0-9_-]*:$/{gsub(/[ :]/,"");print}' "$PROD" | sort | tr '\n' ' ')
[ "$svcs" = "api caddy postgres rabbitmq redis worker " ] && pass "services: $svcs" || fail "unexpected services: $svcs"

for v in pgdata rabbitmq-data caddy-data; do
  awk '/^volumes:/{s=1;next} s&&/^[^ ]/{s=0} s' "$PROD" | grep -q "^  $v:" && pass "top-level volume $v" || fail "top-level volume $v missing"
done
cb=$(svc_block "$PROD" caddy)
echo "$cb" | grep -q -- '- ./Caddyfile:/etc/caddy/Caddyfile:ro' && pass "caddy mounts ./Caddyfile read-only" || fail "caddy Caddyfile mount missing"
echo "$cb" | grep -q -- '- caddy-data:/data' && pass "caddy mounts caddy-data:/data" || fail "caddy-data volume mount missing"
echo "$cb" | grep -q 'DOMAIN: \${DOMAIN}' && pass "caddy env DOMAIN: \${DOMAIN}" || fail "caddy DOMAIN env missing"
echo "$cb" | grep -A1 '^    depends_on:' | grep -q -- '- api' && pass "caddy depends_on api" || fail "caddy does not depend on api"

for s in api worker; do
  blk=$(svc_block "$PROD" "$s")
  echo "$blk" | grep -q '<<: \[\*app-env, \*app-config\]' && pass "$s env merges app-env and app-config" || fail "$s env does not merge both anchors"
  echo "$blk" | grep -q 'env_file' && fail "$s uses env_file" || true
  for d in postgres rabbitmq; do
    echo "$blk" | grep -A1 "^      $d:" | grep -q 'condition: service_healthy' && pass "$s depends_on $d healthy" || fail "$s missing depends_on $d healthy"
  done
done
svc_block "$PROD" api | grep -A1 '^      redis:' | grep -q 'condition: service_healthy' && pass "api depends_on redis healthy" || fail "api missing depends_on redis healthy"

# x-app-env identical to dev.
anchor() { awk -v a="$2" '$0 ~ "^"a {g=1;print;next} g&&/^[^ ]/{g=0} g&&/^  /{print}' "$1"; }
[ "$(anchor docker-compose.yml 'x-app-env:')" = "$(anchor "$PROD" 'x-app-env:')" ] && pass "x-app-env matches docker-compose.yml" || fail "x-app-env differs from docker-compose.yml"
cfg=$(anchor "$PROD" 'x-app-config:')
for v in API_KEYS RATE_LIMIT_PER_MIN MAX_QUEUE_DEPTH MAX_BATCH_SIZE MAX_BATCH_WAIT_MS MAX_ATTEMPTS MODEL_NAME TORCH_THREADS; do
  echo "$cfg" | grep -q "^  $v: \${$v:?$v must be set in .env}\$" && pass "x-app-config $v required" || fail "x-app-config $v missing or not \${$v:?...}"
done

# postgres/redis/rabbitmq same as dev, minus ports/restart/deploy.
strip() { grep -v -E '^    (ports|restart|deploy):|^      - "127\.0\.0\.1:|^      (resources|limits):|^        limits:|^          memory:|^$' ; }
for s in postgres redis rabbitmq; do
  [ "$(svc_block docker-compose.yml "$s" | strip)" = "$(svc_block "$PROD" "$s" | strip)" ] && pass "$s matches docker-compose.yml (minus ports)" \
    || { diff <(svc_block docker-compose.yml "$s" | strip) <(svc_block "$PROD" "$s" | strip); fail "$s differs from docker-compose.yml"; }
done

# No password written: values of secret vars from .env do not appear in the file (values never printed).
leak=0
for v in POSTGRES_PASSWORD RABBITMQ_DEFAULT_PASS API_KEYS; do
  val=$(grep "^$v=" .env | head -n1 | cut -d= -f2- | sed -e 's/^["'"'"']//' -e 's/["'"'"']$//')
  [ -n "$val" ] || continue
  if [ "$v" = API_KEYS ]; then
    IFS=',' read -r -a parts <<<"$val"
    for p in "${parts[@]}"; do [ -n "$p" ] && grep -qF -- "$p" "$PROD" "$CADDY" && { leak=1; echo "secret value of $v found in deploy files"; }; done
  else
    grep -qF -- "$val" "$PROD" "$CADDY" && { leak=1; echo "secret value of $v found in deploy files"; }
  fi
done
grep -i -E '(password|pass|secret)[A-Z_]*:[[:space:]]*[^$[:space:]]' "$PROD" | grep -v '\${' | grep -q . && leak=1
[ "$leak" = 0 ] && pass "no password literal in deploy files" || fail "password literal in deploy files"

# ---------- Caddyfile ----------
expected=$(printf '{$DOMAIN} {\n\treverse_proxy api:3000\n}')
[ "$(cat "$CADDY")" = "$expected" ] && pass "Caddyfile is {\$DOMAIN} { reverse_proxy api:3000 }" || { cat "$CADDY"; fail "Caddyfile content differs"; }
grep -q -E '[a-z0-9-]+\.(com|net|org|io|dev|app|xyz|in|co)\b' "$CADDY" && fail "Caddyfile contains a real domain" || pass "Caddyfile contains no real domain"
if docker run --rm -e DOMAIN=example.test -v "$(pwd)/$CADDY:/etc/caddy/Caddyfile:ro" caddy:2 \
     caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >"$TMP/caddy.out" 2>&1; then
  pass "caddy validate accepts Caddyfile with DOMAIN set"
else
  tail -n 5 "$TMP/caddy.out"; fail "caddy validate rejected Caddyfile"
fi

# ---------- Scope ----------
changed=$( { git diff --name-only main...HEAD; git status --porcelain --untracked-files=all | cut -c4-; } | sort -u)
bad=$(echo "$changed" | grep -v -E '^(deploy/docker-compose\.prod\.yml|deploy/Caddyfile|scripts/verify/f9-2\.sh|PROGRESS\.md|specs/f9-2/.*)$' | grep . || true)
[ -z "$bad" ] && pass "only in-scope files changed" || { echo "$bad"; fail "out-of-scope files changed"; }

echo
[ "$FAIL" = 0 ] && { echo "ALL PASSED"; exit 0; } || { echo "FAILED"; exit 1; }
