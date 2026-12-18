#!/usr/bin/env bash
# Verify f10-1: one PyTorch thread per worker, then batch messages.
# Acceptance criteria from specs/f10-1/spec.md, run in order (AC5 after AC6).
# AC7: RATE_LIMIT_PER_MIN is raised only in the shell environment of `docker compose`;
# .env is never edited (checked by checksum). Never prints .env contents.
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

RAISED=100000
TMP=$(mktemp -d)
API_RAISED=0

cleanup() {
  if [ "$API_RAISED" = 1 ]; then
    # Recreate api with the .env value again (no shell override).
    env -u RATE_LIMIT_PER_MIN docker compose up -d --no-deps api >"$TMP/restore.log" 2>&1 \
      && echo "recreated api without the RATE_LIMIT_PER_MIN override" \
      || { tail -n 20 "$TMP/restore.log"; echo "FAIL: recreating api without the override failed"; }
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

[ -f .env ] || { fail ".env missing"; echo "FAILED"; exit 1; }
ENV_SUM=$(shasum -a 256 .env | cut -d' ' -f1)

wlogs() { docker compose logs --no-color worker 2>/dev/null; }

# ---------- AC1: up --build --scale worker=3 ----------
if docker compose up -d --build --scale worker=3 >"$TMP/up.log" 2>&1; then
  pass "AC1: docker compose up -d --build --scale worker=3"
else
  tail -n 40 "$TMP/up.log"; fail "AC1: docker compose up failed"; echo "FAILED"; exit 1
fi

# Wait for 3 consumers on inference.jobs (model load can take a while).
CONS=""; i=0
while [ "$i" -lt 36 ]; do
  CONS=$(docker compose exec -T rabbitmq rabbitmqctl list_queues -q name consumers 2>/dev/null \
    | awk '$1 == "inference.jobs" { print $2 }')
  [ "$CONS" = 3 ] && break
  sleep 5; i=$((i + 1))
done
[ "$CONS" = 3 ] && pass "inference.jobs has 3 consumers" || fail "inference.jobs has '${CONS}' consumers, want 3"

# ---------- AC2: torch threads: 1 three times ----------
echo "--- docker compose logs worker | grep -i 'torch threads'"
wlogs | grep -i 'torch threads' | tee "$TMP/threads"
N1=$(grep -c 'torch threads: 1$' "$TMP/threads")
NALL=$(grep -ci 'torch threads' "$TMP/threads")
[ "$N1" = 3 ] && [ "$NALL" = 3 ] && pass "AC2: 'torch threads: 1' appears exactly 3 times" \
  || fail "AC2: 'torch threads: 1' x$N1 (all torch-threads lines: $NALL), want 3"
NREADY=$(wlogs | grep -c 'worker ready')
[ "$NREADY" = 3 ] && pass "3 workers logged 'worker ready'" || fail "$NREADY 'worker ready' lines, want 3"
# Threads are set before the model loads and before the broker connection.
for c in $(docker compose ps -q worker); do
  L=$(docker logs "$c" 2>&1)
  t=$(echo "$L" | grep -n 'torch threads' | head -n1 | cut -d: -f1)
  r=$(echo "$L" | grep -n 'worker ready' | head -n1 | cut -d: -f1)
  [ -n "$t" ] && [ -n "$r" ] && [ "$t" -lt "$r" ] && pass "worker ${c:0:12}: torch threads logged before worker ready" \
    || fail "worker ${c:0:12}: torch threads line ($t) not before worker ready ($r)"
done

# ---------- AC3: NCPU and hw.ncpu recorded in PROGRESS.md ----------
NCPU=$(docker info --format '{{.NCPU}}'); HWNCPU=$(sysctl -n hw.ncpu)
echo "docker NCPU=$NCPU  hw.ncpu=$HWNCPU"
F10=$(awk '/^- \[.\] f10-1 /{g=1;print;next} g&&/^- /{g=0} g' PROGRESS.md)
echo "$F10"
echo "$F10" | grep -qE "NCPU\`? = $NCPU\b" && pass "AC3: PROGRESS.md records Docker NCPU = $NCPU" \
  || fail "AC3: PROGRESS.md f10-1 entry lacks Docker NCPU = $NCPU"
echo "$F10" | grep -qE "hw\.ncpu\`? = $HWNCPU\b" && pass "AC3: PROGRESS.md records hw.ncpu = $HWNCPU" \
  || fail "AC3: PROGRESS.md f10-1 entry lacks hw.ncpu = $HWNCPU"
MEM=$(sysctl -n hw.memsize)
echo "$F10" | grep -q "$MEM" && pass "PROGRESS.md records hw.memsize" || fail "PROGRESS.md lacks hw.memsize $MEM"
BRAND=$(sysctl -n machdep.cpu.brand_string)
echo "$F10" | grep -qF "$BRAND" && pass "PROGRESS.md records CPU '$BRAND'" || fail "PROGRESS.md lacks CPU '$BRAND'"

# Wait for the api to accept jobs.
i=0; code=000
while [ "$i" -lt 30 ]; do
  code=$(hcode); [ "$code" = 202 ] && break
  sleep 2; i=$((i + 1))
done
[ "$code" = 202 ] && pass "api accepts POST /jobs (202)" || fail "api POST /jobs -> $code"

# ---------- AC4: smoke 20/20 done ----------
SMOKE=$(H="$H" API="$API" ./scripts/smoke.sh 2>&1); SRC=$?
echo "$SMOKE"
echo "$SMOKE" | grep -qx '20/20 done' && [ "$SRC" = 0 ] && pass "AC4: smoke prints 20/20 done" \
  || fail "AC4: smoke exit=$SRC, output above"

# ---------- AC7: raise RATE_LIMIT_PER_MIN in the shell env of docker compose ----------
API_RAISED=1
if RATE_LIMIT_PER_MIN=$RAISED docker compose up -d --no-deps api >"$TMP/raise.log" 2>&1; then
  pass "AC7: RATE_LIMIT_PER_MIN=$RAISED docker compose up -d --no-deps api"
else
  tail -n 20 "$TMP/raise.log"; fail "AC7: docker compose up api with raised RATE_LIMIT_PER_MIN failed"
fi
GOT=$(docker compose exec -T api printenv RATE_LIMIT_PER_MIN 2>/dev/null | tr -d '\r')
[ "$GOT" = "$RAISED" ] && pass "AC7: api container sees RATE_LIMIT_PER_MIN=$RAISED" \
  || fail "AC7: api container has RATE_LIMIT_PER_MIN='$GOT', want $RAISED (env_file: .env is not overridden by the shell)"
[ "$(shasum -a 256 .env | cut -d' ' -f1)" = "$ENV_SUM" ] && pass "AC7: .env unchanged" || fail "AC7: .env was modified"

i=0; code=000
while [ "$i" -lt 30 ]; do
  code=$(hcode); [ "$code" = 202 ] && break
  sleep 2; i=$((i + 1))
done
[ "$code" = 202 ] && pass "api accepts POST /jobs after recreate" || fail "api POST /jobs after recreate -> $code"

# Only batch-size lines from the chaos run count for AC5.
BEFORE_BS=$(wlogs | grep -ci 'batch size')

# ---------- AC6: chaos exit=0 ----------
H="$H" node scripts/chaos.js 2>&1 | tee "$TMP/chaos.out"
RC=${PIPESTATUS[0]}
echo "exit=$RC"
[ "$RC" -eq 0 ] && pass "AC6: chaos exit=0" || fail "AC6: chaos exit=$RC"

# ---------- AC5: batch sizes above 1 under chaos load (after AC6) ----------
echo "--- docker compose logs worker | grep -i 'batch size' | tail -5"
wlogs | grep -i 'batch size' | tail -5 | tee "$TMP/last5"
SIZES=$(grep -oE 'batch size=[0-9]+' "$TMP/last5" | sed 's/.*=//' | tr '\n' ' ')
echo "last 5 sizes: $SIZES"
echo "$SIZES" | tr ' ' '\n' | grep -qE '^([2-9]|1[0-6])$' && pass "AC5: tail -5 shows sizes above 1" \
  || fail "AC5: tail -5 sizes '$SIZES' show none above 1"
ALL=$(docker compose logs --no-color worker 2>/dev/null | grep -i 'batch size' | grep -oE 'batch size=[0-9]+' | sed 's/.*=//')
NOW_BS=$(echo "$ALL" | grep -c .)
[ "$NOW_BS" -gt "$BEFORE_BS" ] && pass "chaos run logged $((NOW_BS - BEFORE_BS)) batch-size lines" \
  || echo "NOTE: batch-size line count did not grow in current containers (killed workers' logs drop out)"
MAX=$(echo "$ALL" | sort -n | tail -n1); OVER=$(echo "$ALL" | awk '$1 > 16 || $1 < 1' | grep -c .)
echo "max batch size seen: ${MAX:-none}"
[ "${MAX:-0}" -gt 1 ] && pass "a batch above 1 was processed (max $MAX)" || fail "no batch above 1 in worker logs"
[ "$OVER" = 0 ] && pass "every batch size within 1..16" || fail "$OVER batch sizes outside 1..16"

wlogs | grep -qE 'requeue=True' && fail "a log line mentions requeue=True" || true

# ---------- Scope ----------
[ "$(shasum -a 256 .env | cut -d' ' -f1)" = "$ENV_SUM" ] && pass ".env unchanged at end" || fail ".env changed"
changed=$( { git diff --name-only main...HEAD; git status --porcelain --untracked-files=all | cut -c4-; } | sort -u)
bad=$(echo "$changed" | grep -v -E '^(docker-compose\.yml|worker/(worker|db|model)\.py|worker/tests/.*|PROGRESS\.md|scripts/verify/f10-1\.sh|specs/f10-1/.*)$' | grep . || true)
[ -z "$bad" ] && pass "only in-scope files changed" || { echo "$bad"; fail "out-of-scope files changed"; }

echo
[ "$FAIL" = 0 ] && { echo "ALL PASSED"; exit 0; } || { echo "FAILED"; exit 1; }
