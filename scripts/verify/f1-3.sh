#!/usr/bin/env bash
# Verify f1-3: model run and RabbitMQ warm-up (everything outside the repo).
# Acceptance criteria from specs/f1-3/spec.md.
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

VENV="$HOME/venvs/ie-model"
PY="$VENV/bin/python"
TUT="$HOME/scratch/rabbit-tutorials"
TMP=$(mktemp -d)
W1_PID=""; W2_PID=""
cleanup() {
  for p in $W1_PID $W2_PID; do kill "$p" 2>/dev/null; done
  wait 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

[ -f .env ] || { echo "FAIL: .env not found"; exit 1; }
set -a; . ./.env; set +a
[ -n "${RABBITMQ_URL:-}" ] || { echo "FAIL: RABBITMQ_URL not set in .env"; exit 1; }

# ---------- Scope: no app files changed ----------
CHANGED=$( { git diff --name-only main...HEAD; git diff --name-only; git ls-files --others --exclude-standard; } | sort -u \
  | grep -vE '^(specs/f1-3/|scripts/verify/f1-3\.sh$|PROGRESS\.md$)' || true)
if [ -z "$CHANGED" ]; then pass "no repo files changed outside specs/f1-3"; else fail "unexpected repo changes: $CHANGED"; fi

# ---------- Venv ----------
if [ -x "$PY" ]; then pass "venv python exists"; else fail "venv python missing at $PY"; fi
if "$PY" --version 2>&1 | grep -qE '^Python 3\.11\.'; then pass "venv is Python 3.11"; else fail "venv not Python 3.11: $("$PY" --version 2>&1)"; fi
if "$PY" -c 'import torch, transformers' 2>/dev/null; then pass "torch and transformers importable"; else fail "torch/transformers not importable"; fi

# ---------- AC1: model prints one POSITIVE and one NEGATIVE with scores ----------
MODEL_OUT=$("$PY" - <<'EOF' 2>/dev/null
import json
from transformers import pipeline
clf = pipeline("sentiment-analysis", model="distilbert/distilbert-base-uncased-finetuned-sst-2-english")
for r in clf(["Delivery was fast", "It broke after one day"]):
    print(json.dumps({"label": r["label"], "score": float(r["score"])}))
EOF
)
echo "$MODEL_OUT"
L1=$(echo "$MODEL_OUT" | sed -n 1p); L2=$(echo "$MODEL_OUT" | sed -n 2p)
chk_line() {
  echo "$1" | node -e '
    const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
    process.exit(r.label === process.argv[1] && typeof r.score === "number" && r.score > 0 && r.score <= 1 ? 0 : 1);
  ' "$2" 2>/dev/null
}
if [ "$(echo "$MODEL_OUT" | grep -c .)" = 2 ]; then pass "model returned 2 results"; else fail "model did not return exactly 2 results"; fi
if chk_line "$L1" POSITIVE; then pass "AC1: 'Delivery was fast' -> POSITIVE with score"; else fail "AC1: first result not POSITIVE with score: $L1"; fi
if chk_line "$L2" NEGATIVE; then pass "AC1: 'It broke after one day' -> NEGATIVE with score"; else fail "AC1: second result not NEGATIVE with score: $L2"; fi

# ---------- AC2: npm ls amqplib ----------
if [ -d "$TUT" ]; then pass "$TUT exists"; else fail "$TUT missing"; fi
if (cd "$TUT" && npm ls amqplib 2>/dev/null) | grep -q 'amqplib@'; then pass "AC2: npm ls lists amqplib"; else fail "AC2: npm ls does not list amqplib"; fi

# ---------- Static checks on tutorial files ----------
for f in send.js receive.js new_task.js worker.js; do
  p="$TUT/$f"
  if [ -f "$p" ]; then pass "$f exists"; else fail "$f missing"; continue; fi
  if grep -q 'amqp.connect(process.env.RABBITMQ_URL' "$p"; then pass "$f connects with process.env.RABBITMQ_URL"; else fail "$f does not connect with process.env.RABBITMQ_URL"; fi
  if grep -q "amqp://localhost" "$p"; then fail "$f still has amqp://localhost"; else pass "$f has no amqp://localhost"; fi
  if grep -qE 'noAck:[[:space:]]*true' "$p"; then fail "$f uses noAck: true"; else pass "$f has no noAck: true"; fi
  if grep -qi 'requeue' "$p"; then fail "$f mentions requeue"; else pass "$f has no requeue"; fi
  if grep -qE 'nack|reject' "$p"; then fail "$f uses nack/reject"; else pass "$f has no nack/reject"; fi
  if [ -n "${RABBITMQ_DEFAULT_PASS:-}" ] && grep -qF "$RABBITMQ_DEFAULT_PASS" "$p"; then fail "$f contains hard-coded password"; else pass "$f has no hard-coded password"; fi
  if grep -qE 'amqp://[^"'\''[:space:]]*:[^"'\''[:space:]]*@' "$p"; then fail "$f contains credentials in a URL"; else pass "$f has no credentials URL"; fi
done
for f in receive.js worker.js; do
  p="$TUT/$f"; [ -f "$p" ] || continue
  if grep -qE 'noAck:[[:space:]]*false' "$p"; then pass "$f uses noAck: false"; else fail "$f missing noAck: false"; fi
  if grep -q 'channel.ack(msg)' "$p"; then pass "$f calls channel.ack(msg)"; else fail "$f missing channel.ack(msg)"; fi
done
if grep -q 'prefetch(1)' "$TUT/worker.js" 2>/dev/null; then pass "worker.js uses prefetch(1)"; else fail "worker.js missing prefetch(1)"; fi
if grep -qE 'persistent:[[:space:]]*true' "$TUT/new_task.js" 2>/dev/null; then pass "new_task.js sends persistent"; else fail "new_task.js missing persistent: true"; fi
if grep -qE 'durable:[[:space:]]*true' "$TUT/new_task.js" 2>/dev/null && grep -qE 'durable:[[:space:]]*true' "$TUT/worker.js" 2>/dev/null; then pass "task_queue declared durable"; else fail "task_queue not declared durable"; fi

# ---------- Broker reachable ----------
if docker compose exec -T rabbitmq rabbitmq-diagnostics -q ping >/dev/null 2>&1; then pass "rabbitmq container up"; else fail "rabbitmq container not reachable"; echo "FAILED"; exit 1; fi

queue_depth() {
  docker compose exec -T rabbitmq rabbitmqctl -q list_queues name messages 2>/dev/null | awk -v q="$1" '$1==q{print $2}'
}

# Queue stats lag behind acks; poll up to 15 s for the depth to reach 0.
queue_depth_settled() {
  local d i=0
  while [ $i -lt 15 ]; do d=$(queue_depth "$1"); [ "$d" = 0 ] && break; sleep 1; i=$((i+1)); done
  echo "$d"
}

# ---------- Hello World round trip ----------
(cd "$TUT" && exec node receive.js) >"$TMP/recv.log" 2>&1 &
W1_PID=$!
wait_for() { # file pattern seconds
  local i=0; while [ $i -lt $(( $3 * 10 )) ]; do grep -q "$2" "$1" 2>/dev/null && return 0; sleep 0.1; i=$((i+1)); done; return 1
}
if wait_for "$TMP/recv.log" 'Waiting for messages' 10; then pass "receive.js started"; else fail "receive.js did not start: $(cat "$TMP/recv.log")"; fi
if (cd "$TUT" && node send.js 2>&1) | grep -q 'Sent Hello World!'; then pass "send.js sent Hello World!"; else fail "send.js failed"; fi
if wait_for "$TMP/recv.log" 'Received Hello World!' 10; then pass "receive.js received Hello World!"; else fail "receive.js did not receive: $(cat "$TMP/recv.log")"; fi
D=$(queue_depth_settled hello)
if [ "${D:-x}" = 0 ]; then pass "hello queue empty after ack"; else fail "hello queue depth is '${D:-unknown}' (expected 0)"; fi
kill "$W1_PID" 2>/dev/null; wait "$W1_PID" 2>/dev/null; W1_PID=""

# ---------- AC3: five tasks alternate between two workers ----------
PRE=$(queue_depth task_queue)
if [ -n "$PRE" ] && [ "$PRE" != 0 ]; then
  fail "task_queue already holds $PRE messages; drain it before running AC3/AC4"
else
  (cd "$TUT" && exec node worker.js) >"$TMP/w1.log" 2>&1 &
  W1_PID=$!
  wait_for "$TMP/w1.log" 'Waiting for messages' 10 || fail "worker 1 did not start: $(cat "$TMP/w1.log")"
  (cd "$TUT" && exec node worker.js) >"$TMP/w2.log" 2>&1 &
  W2_PID=$!
  wait_for "$TMP/w2.log" 'Waiting for messages' 10 || fail "worker 2 did not start: $(cat "$TMP/w2.log")"
  sleep 1

  for n in 1 2 3 4 5; do
    (cd "$TUT" && node new_task.js "Task $n.") >/dev/null 2>&1 || fail "new_task.js run $n failed"
  done
  i=0
  while [ $i -lt 150 ]; do
    T=$(cat "$TMP/w1.log" "$TMP/w2.log" | grep -c 'Received Task [1-5]\.')
    DN=$(cat "$TMP/w1.log" "$TMP/w2.log" | grep -c 'Done')
    [ "$T" -ge 5 ] && [ "$DN" -ge 5 ] && break
    sleep 0.1; i=$((i+1))
  done
  got() { grep -oE 'Received Task [1-5]\.' "$1" | grep -oE '[1-5]' | tr -d '\n'; }
  G1=$(got "$TMP/w1.log"); G2=$(got "$TMP/w2.log")
  echo "worker 1 got tasks: ${G1:-none}; worker 2 got tasks: ${G2:-none}"
  if [ "$(( ${#G1} + ${#G2} ))" = 5 ]; then pass "all 5 tasks delivered exactly once"; else fail "expected 5 deliveries, got $(( ${#G1} + ${#G2} ))"; fi
  if { [ "$G1" = 135 ] && [ "$G2" = 24 ]; } || { [ "$G1" = 24 ] && [ "$G2" = 135 ]; }; then
    pass "AC3: tasks alternate between the two workers"
  else
    fail "AC3: tasks did not alternate (w1=$G1 w2=$G2)"
  fi

  # ---------- AC4: worker stopped mid-task -> other worker gets it ----------
  (cd "$TUT" && node new_task.js "Long task..........") >/dev/null 2>&1 || fail "new_task.js long task failed"
  if wait_for "$TMP/w1.log" 'Received Long task' 5; then VICTIM=$W1_PID; VLOG=w1; OTHER=w2
  elif wait_for "$TMP/w2.log" 'Received Long task' 5; then VICTIM=$W2_PID; VLOG=w2; OTHER=w1
  else VICTIM=""; fi
  if [ -z "$VICTIM" ]; then
    fail "AC4: no worker received the long task"
  else
    sleep 1
    kill -INT "$VICTIM" 2>/dev/null; wait "$VICTIM" 2>/dev/null
    [ "$VLOG" = w1 ] && W1_PID="" || W2_PID=""
    if grep -q 'Done' <(grep -A1 'Received Long task' "$TMP/$VLOG.log"); then fail "AC4: victim finished before being stopped"; fi
    if wait_for "$TMP/$OTHER.log" 'Received Long task' 10; then pass "AC4: long task redelivered to the other worker"; else fail "AC4: long task not redelivered to the other worker"; fi
    i=0
    while [ $i -lt 150 ]; do
      grep -A1 'Received Long task' "$TMP/$OTHER.log" | grep -q 'Done' && break
      sleep 0.1; i=$((i+1))
    done
    if grep -A1 'Received Long task' "$TMP/$OTHER.log" | grep -q 'Done'; then
      pass "AC4: surviving worker finished the long task"
    else
      fail "AC4: surviving worker did not finish the long task"
    fi
  fi
  D=$(queue_depth_settled task_queue)
  if [ "${D:-x}" = 0 ]; then pass "task_queue empty after test"; else fail "task_queue depth is '${D:-unknown}' after test (expected 0)"; fi
fi

if [ "$FAIL" = 0 ]; then echo "ALL PASSED"; else echo "FAILED"; fi
exit "$FAIL"
