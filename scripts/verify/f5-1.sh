#!/usr/bin/env bash
# Verify f5-1: Dockerfiles for API and worker.
# Acceptance criteria from specs/f5-1/spec.md; checks from specs/f5-1/design.md (Verification).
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

SST2=distilbert/distilbert-base-uncased-finetuned-sst-2-english
API_DF=api/Dockerfile
WK_DF=worker/Dockerfile
LOGDIR=$(mktemp -d)
trap 'rm -rf "$LOGDIR"' EXIT

# ---------- Files ----------
for f in "$API_DF" api/.dockerignore "$WK_DF" worker/.dockerignore; do
  [ -f "$f" ] && pass "$f exists" || fail "$f missing"
done

# ---------- Static: no COPY . . ----------
for df in "$API_DF" "$WK_DF"; do
  if grep -qE '^\s*COPY\s+(--[^ ]+\s+)*\.\s+\.?/?\s*$' "$df" 2>/dev/null; then
    fail "$df uses COPY . ."
  else
    pass "$df has no COPY . ."
  fi
done

# ---------- Static: .dockerignore entries ----------
for di in api/.dockerignore worker/.dockerignore; do
  for entry in .env node_modules __pycache__ .venv; do
    if grep -qxE "\s*/?(\*\*/)?${entry//./\\.}/?\s*" "$di" 2>/dev/null; then
      pass "$di lists $entry"
    else
      fail "$di does not list $entry"
    fi
  done
done

# ---------- Static: no ENV/ARG holding a URL or secret ----------
for df in "$API_DF" "$WK_DF"; do
  # Join backslash continuations so multi-line ENV instructions are checked whole.
  BAD=$(sed -e ':a' -e '/\\$/N; s/\\\n/ /; ta' "$df" 2>/dev/null | grep -E '^\s*(ENV|ARG)\s' \
    | grep -iE '://|_URL|PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|_PASS\b|change-me' || true)
  if [ -z "$BAD" ]; then
    pass "$df has no ENV/ARG holding a URL or secret"
  else
    fail "$df ENV/ARG holds a URL or secret: $BAD"
  fi
done

# ---------- Static: api npm ci without --omit=dev ----------
if grep -qE '^\s*RUN\b.*\bnpm ci\b' "$API_DF"; then pass "api runs npm ci"; else fail "api does not run npm ci"; fi
if grep -vE '^\s*#' "$API_DF" | grep -qE -- '--omit[= ]dev|--production|--only[= ]prod'; then
  fail "api Dockerfile omits dev dependencies"
else
  pass "api npm ci keeps dev dependencies"
fi

# ---------- Static: worker MODEL_NAME arg and HF_HUB_OFFLINE ordering ----------
if grep -qE "^\s*ARG\s+MODEL_NAME=${SST2}\s*$" "$WK_DF"; then
  pass "worker ARG MODEL_NAME defaults to $SST2"
else
  fail "worker ARG MODEL_NAME default is not $SST2"
fi
if grep -qE '^\s*ENV\s+MODEL_NAME=\$\{?MODEL_NAME\}?' "$WK_DF"; then
  pass "worker ENV MODEL_NAME set from ARG"
else
  fail "worker ENV MODEL_NAME not set from ARG"
fi
DL_LINE=$(grep -nE '^\s*RUN\b.*(model\.load|from_pretrained|snapshot_download|pipeline\()' "$WK_DF" | head -n1 | cut -d: -f1)
OFF_LINE=$(grep -nE '^\s*ENV\b.*HF_HUB_OFFLINE=1' "$WK_DF" | head -n1 | cut -d: -f1)
if [ -n "$DL_LINE" ] && [ -n "$OFF_LINE" ] && [ "$OFF_LINE" -gt "$DL_LINE" ]; then
  pass "worker HF_HUB_OFFLINE=1 set after model download (line $OFF_LINE > $DL_LINE)"
else
  fail "worker HF_HUB_OFFLINE=1 not set after model download (download=${DL_LINE:-none}, offline=${OFF_LINE:-none})"
fi

# ---------- AC: builds ----------
API_BUILT=0; WK_BUILT=0
if docker build -t ie-api ./api >"$LOGDIR/api.log" 2>&1; then
  pass "AC: docker build -t ie-api ./api"; API_BUILT=1
else
  tail -n 30 "$LOGDIR/api.log"; fail "AC: docker build -t ie-api ./api"
fi
if docker build -t ie-worker ./worker >"$LOGDIR/worker.log" 2>&1; then
  pass "AC: docker build -t ie-worker ./worker"; WK_BUILT=1
else
  tail -n 30 "$LOGDIR/worker.log"; fail "AC: docker build -t ie-worker ./worker"
fi

# ---------- AC: worker predicts offline ----------
if [ "$WK_BUILT" = 1 ]; then
  OUT=$(docker run --rm --net=none ie-worker python -c "import model as m;print(m.predict(['ok']))" 2>"$LOGDIR/pred.err" | tail -n1)
  echo "predict output: $OUT"
  if echo "$OUT" | grep -qE "^\[\{'label': 'POSITIVE', 'score': [0-9.e-]+\}\]$"; then
    pass "AC: --net=none predict(['ok']) prints POSITIVE"
  else
    tail -n 20 "$LOGDIR/pred.err"; fail "AC: --net=none predict(['ok']) did not print POSITIVE"
  fi
fi

# ---------- No .env / URLs inside images ----------
check_env() {
  local img=$1 out
  out=$(docker run --rm "$img" sh -c 'ls -a /app; echo ---ENV---; env' 2>&1)
  if [ $? -ne 0 ]; then fail "$img: could not run ls/env"; return; fi
  if echo "$out" | sed '/---ENV---/,$d' | grep -qxE '\.env(\..*)?'; then
    fail "$img: /app contains a .env file"
  else
    pass "$img: no .env in /app"
  fi
  for v in DATABASE_URL RABBITMQ_URL REDIS_URL API_KEYS POSTGRES_PASSWORD RABBITMQ_DEFAULT_PASS; do
    if echo "$out" | sed '1,/---ENV---/d' | grep -qE "^${v}="; then
      fail "$img: env has $v"
    else
      pass "$img: env has no $v"
    fi
  done
}
[ "$API_BUILT" = 1 ] && check_env ie-api
[ "$WK_BUILT" = 1 ] && check_env ie-worker

# ---------- No credentials in docker history ----------
# Secret values are read from the repo .env and never printed.
SECRETS_FILE="$LOGDIR/secrets"
: >"$SECRETS_FILE"
echo "change-me" >>"$SECRETS_FILE"
if [ -f .env ]; then
  envval() { grep -E "^$1=" .env | tail -n1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//'; }
  for k in POSTGRES_PASSWORD RABBITMQ_DEFAULT_PASS; do
    v=$(envval "$k"); [ -n "$v" ] && printf '%s\n' "$v" >>"$SECRETS_FILE"
  done
  for k in DATABASE_URL RABBITMQ_URL REDIS_URL; do
    v=$(envval "$k")
    # password part of scheme://user:pass@host
    p=$(printf '%s' "$v" | sed -nE 's#^[a-z+]+://[^:/@]*:([^@]+)@.*#\1#p')
    [ -n "$p" ] && printf '%s\n' "$p" >>"$SECRETS_FILE"
  done
  ak=$(envval API_KEYS)
  if [ -n "$ak" ]; then printf '%s' "$ak" | tr ',' '\n' | sed 's/^ *//;s/ *$//' | grep -v '^$' >>"$SECRETS_FILE"; fi
else
  echo "NOTE: no .env in repo; history check only looks for change-me"
fi
NSECRETS=$(grep -c . "$SECRETS_FILE")
for img in ie-api ie-worker; do
  [ "$img" = ie-api ] && [ "$API_BUILT" != 1 ] && continue
  [ "$img" = ie-worker ] && [ "$WK_BUILT" != 1 ] && continue
  docker history --no-trunc --format '{{.CreatedBy}}' "$img" >"$LOGDIR/$img.hist" 2>&1
  if grep -qF -f "$SECRETS_FILE" "$LOGDIR/$img.hist"; then
    fail "$img: docker history contains a credential (value not shown)"
  else
    pass "$img: docker history contains none of $NSECRETS known credential values"
  fi
  if grep -qE '(ENV|ARG).*(DATABASE_URL|RABBITMQ_URL|REDIS_URL)=' "$LOGDIR/$img.hist"; then
    fail "$img: docker history sets a connection URL via ENV/ARG"
  else
    pass "$img: docker history sets no connection URL via ENV/ARG"
  fi
done

# ---------- Worker image: psycopg, torch, CMD, files ----------
if [ "$WK_BUILT" = 1 ]; then
  PQ=$(docker run --rm --net=none ie-worker python -c "import psycopg; print(psycopg.pq.version())" 2>"$LOGDIR/pq.err" | tail -n1)
  if echo "$PQ" | grep -qE '^[0-9]+$'; then
    pass "worker: psycopg imports offline, libpq version $PQ"
  else
    tail -n 10 "$LOGDIR/pq.err"; fail "worker: psycopg import / libpq version failed (got '$PQ')"
  fi

  NV=$(docker run --rm ie-worker sh -c "pip list 2>/dev/null | grep -i nvidia" 2>/dev/null || true)
  if [ -z "$NV" ]; then pass "worker: no nvidia-* packages"; else echo "$NV"; fail "worker: nvidia packages installed"; fi

  TV=$(docker run --rm --net=none ie-worker python -c "import torch; print(torch.__version__)" 2>/dev/null | tail -n1)
  ARCH=$(docker image inspect --format '{{.Architecture}}' ie-worker 2>/dev/null)
  echo "torch version: $TV (image arch: $ARCH)"
  if [ -z "$TV" ]; then
    fail "worker: torch did not import"
  elif [ "$ARCH" = amd64 ]; then
    case "$TV" in *+cpu) pass "worker: torch $TV is CPU build (amd64)";; *) fail "worker: torch $TV lacks +cpu on amd64";; esac
  else
    pass "worker: torch $TV imports ($ARCH; +cpu suffix not required)"
  fi

  CMDJ=$(docker image inspect --format '{{json .Config.Cmd}}' ie-worker 2>/dev/null)
  if [ "$CMDJ" = '["python","worker.py"]' ]; then pass "worker: CMD is [\"python\",\"worker.py\"]"; else fail "worker: CMD is $CMDJ"; fi
  WD=$(docker image inspect --format '{{.Config.WorkingDir}}' ie-worker 2>/dev/null)
  [ "$WD" = /app ] && pass "worker: WORKDIR is /app" || fail "worker: WORKDIR is '$WD'"

  LS=$(docker run --rm --net=none ie-worker ls -a /app 2>/dev/null)
  for f in model.py db.py worker.py; do
    echo "$LS" | grep -qx "$f" && pass "worker: /app/$f present" || fail "worker: /app/$f missing"
  done
  echo "$LS" | grep -qx tests && fail "worker: /app/tests present" || pass "worker: no /app/tests"
fi

# ---------- API image: openssl, prisma CLI, server, no tests ----------
if [ "$API_BUILT" = 1 ]; then
  CHK=$(docker run --rm --net=none ie-api sh -c '
    command -v openssl >/dev/null && echo OPENSSL_OK
    [ -e /app/node_modules/.bin/prisma ] && echo PRISMA_OK
    [ -f /app/src/server.js ] && echo SERVER_OK
    [ -e /app/tests ] && echo TESTS_PRESENT
    true' 2>/dev/null)
  echo "$CHK" | grep -qx OPENSSL_OK && pass "api: openssl present" || fail "api: openssl missing"
  echo "$CHK" | grep -qx PRISMA_OK && pass "api: node_modules/.bin/prisma present" || fail "api: node_modules/.bin/prisma missing"
  echo "$CHK" | grep -qx SERVER_OK && pass "api: src/server.js present" || fail "api: src/server.js missing"
  echo "$CHK" | grep -qx TESTS_PRESENT && fail "api: /app/tests present" || pass "api: no /app/tests"
fi

if [ "$FAIL" = 0 ]; then echo "ALL PASS"; else echo "FAILED"; fi
exit "$FAIL"
