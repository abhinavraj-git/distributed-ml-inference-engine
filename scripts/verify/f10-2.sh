#!/usr/bin/env bash
# Verify f10-2: report.js, k6 load script, benchmark matrix.
# Acceptance criteria from specs/f10-2/spec.md and the Verification block of specs/f10-2/design.md.
# Needs the local compose stack running (api with a raised RATE_LIMIT_PER_MIN, workers up) and k6.
# Deletes the bench-key jobs its own k6 run creates. Never prints .env contents; never edits .env.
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
qv() { docker compose exec -T postgres psql -U app -d inference -At -c "$1"; }

TMP=$(mktemp -d)
K6_START=""
cleanup() {
  if [ -n "$K6_START" ]; then
    qv "DELETE FROM jobs WHERE api_key = 'bench-key' AND created_at >= '$K6_START'::timestamptz" >/dev/null 2>&1 \
      && echo "deleted bench-key jobs created since $K6_START" \
      || echo "FAIL: could not delete bench-key jobs created since $K6_START"
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

[ -f .env ] || { fail ".env missing"; echo "FAILED"; exit 1; }
ENV_SUM=$(shasum -a 256 .env | cut -d' ' -f1)

# Stack is up
code=$(curl -s -o /dev/null -w '%{http_code}' "$API/health" || true)
[ "$code" = 200 ] && pass "api /health answers 200" || fail "api /health answered '$code' (is the stack running?)"

# ---------------------------------------------------------------------------
# AC1: node scripts/report.js 2020-01-01T00:00:00Z prints five labelled values
# ---------------------------------------------------------------------------
LABEL_RE='^(jobs|jobs_per_sec|p50_ms|p95_ms|p99_ms): '
if node scripts/report.js 2020-01-01T00:00:00Z >"$TMP/r1.out" 2>"$TMP/r1.err"; then
  pass "AC1 report.js exits 0"
else
  fail "AC1 report.js exited non-zero: $(cat "$TMP/r1.err")"
fi
cat "$TMP/r1.out"
labels=$(cut -d: -f1 "$TMP/r1.out" | paste -sd, -)
[ "$labels" = "jobs,jobs_per_sec,p50_ms,p95_ms,p99_ms" ] \
  && pass "AC1 five labels in order" || fail "AC1 labels were '$labels'"
[ "$(wc -l <"$TMP/r1.out" | tr -d ' ')" = 5 ] && pass "AC1 exactly five lines" || fail "AC1 not exactly five lines"
bad=$(grep -Evc "$LABEL_RE" "$TMP/r1.out" || true)
[ "$bad" = 0 ] && pass "AC1 every line is 'label: value'" || fail "AC1 $bad line(s) not 'label: value'"
# With the history of done jobs, every value is a non-empty number.
nonnum=$(sed -E 's/^[a-z0-9_]+: //' "$TMP/r1.out" | grep -Evc '^-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?$' || true)
[ "$nonnum" = 0 ] && pass "AC1 all five values are numbers" || fail "AC1 $nonnum value(s) empty or non-numeric"
jobs_all=$(sed -n 's/^jobs: //p' "$TMP/r1.out")
db_all=$(qv "SELECT count(*) FROM jobs WHERE status = 'done' AND created_at >= '2020-01-01T00:00:00Z'" | tr -d '[:space:]')
# Jobs may complete between the two queries; report must not exceed the later DB count.
if [ -n "$jobs_all" ] && [ -n "$db_all" ] && [ "$jobs_all" -le "$db_all" ] && [ "$jobs_all" -gt 0 ]; then
  pass "AC1 jobs ($jobs_all) consistent with DB done count ($db_all)"
else
  fail "AC1 jobs '$jobs_all' vs DB done count '$db_all'"
fi

# Zero jobs (future start): values printed as returned, no failure
if node scripts/report.js 2999-01-01T00:00:00Z >"$TMP/r0.out" 2>"$TMP/r0.err"; then
  if [ "$(head -1 "$TMP/r0.out")" = "jobs: 0" ] && [ "$(wc -l <"$TMP/r0.out" | tr -d ' ')" = 5 ]; then
    pass "report.js future start prints jobs: 0 and five lines"
  else
    fail "report.js future start output: $(tr '\n' ' ' <"$TMP/r0.out")"
  fi
else
  fail "report.js future start exited non-zero: $(cat "$TMP/r0.err")"
fi

# Invalid or injection-like start: usage to stderr, exit 2, psql never reached.
# A fake `docker` first on PATH records any call.
mkdir -p "$TMP/bin"
cat >"$TMP/bin/docker" <<EOF
#!/bin/sh
echo "\$@" >>"$TMP/docker-called"
exit 0
EOF
chmod +x "$TMP/bin/docker"
check_reject() {
  local desc=$1; shift
  rm -f "$TMP/docker-called"
  PATH="$TMP/bin:$PATH" node scripts/report.js "$@" >"$TMP/bad.out" 2>"$TMP/bad.err"
  local rc=$?
  if [ "$rc" = 2 ] && [ ! -s "$TMP/bad.out" ] && grep -q usage "$TMP/bad.err" && [ ! -e "$TMP/docker-called" ]; then
    pass "report.js rejects $desc (exit 2, usage, docker not called)"
  else
    fail "report.js $desc: rc=$rc stdout='$(cat "$TMP/bad.out")' docker_called=$([ -e "$TMP/docker-called" ] && echo yes || echo no)"
  fi
}
check_reject "missing argument"
check_reject "date without time" "2020-01-01"
check_reject "no timezone" "2020-01-01T00:00:00"
check_reject "impossible month" "2020-13-01T00:00:00Z"
check_reject "SQL injection text" "2020-01-01T00:00:00Z'; DROP TABLE jobs; --"
check_reject "shell injection text" '2020-01-01T00:00:00Z$(touch /tmp/x)'
check_reject "trailing newline payload" $'2020-01-01T00:00:00Z\n\\! echo hi'
check_reject "plain word" "yesterday"
# Valid offset form is accepted (reaches docker)
rm -f "$TMP/docker-called"
PATH="$TMP/bin:$PATH" node scripts/report.js "2020-01-01T00:00:00.123456+05:30" >/dev/null 2>&1
[ -e "$TMP/docker-called" ] && pass "report.js accepts fractional seconds with +hh:mm offset" \
  || fail "report.js rejected 2020-01-01T00:00:00.123456+05:30"

# jobs table still intact after injection attempts
qv "SELECT 1 FROM jobs LIMIT 1" >/dev/null 2>&1 && pass "jobs table intact" || fail "jobs table missing"

# ---------------------------------------------------------------------------
# AC2: k6 run -e RATE=5 -e DURATION=10s scripts/load.k6.js passes the 202 check
# ---------------------------------------------------------------------------
if ! command -v k6 >/dev/null; then
  fail "AC2 k6 not installed"
else
  depth=$(docker compose exec -T rabbitmq rabbitmqctl list_queues -q name messages 2>/dev/null | awk '$1=="inference.jobs"{print $2}')
  echo "inference.jobs depth before k6: ${depth:-unknown}"
  K6_START=$(qv "SELECT to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')" | tr -d '[:space:]')
  echo "k6 start: $K6_START"
  if k6 run -e RATE=5 -e DURATION=10s scripts/load.k6.js >"$TMP/k6.out" 2>&1; then
    pass "AC2 k6 exits 0 (checks threshold rate==1.0 met)"
  else
    fail "AC2 k6 exited non-zero"; tail -n 40 "$TMP/k6.out"
  fi
  grep -E 'status is 202|checks' "$TMP/k6.out" | head -5
  grep -q 'status is 202' "$TMP/k6.out" && pass "AC2 k6 summary names the 'status is 202' check" \
    || fail "AC2 'status is 202' not in k6 summary"
  grep -Eq '✗ status is 202' "$TMP/k6.out" && fail "AC2 k6 shows failed 'status is 202' checks" \
    || pass "AC2 no failed 'status is 202' checks"

  n=$(qv "SELECT count(*) FROM jobs WHERE api_key = 'bench-key' AND created_at >= '$K6_START'::timestamptz" | tr -d '[:space:]')
  if [ -n "$n" ] && [ "$n" -ge 49 ] && [ "$n" -le 52 ]; then
    pass "AC2 k6 created $n bench-key jobs (~50 expected)"
  else
    fail "AC2 k6 created '$n' bench-key jobs, expected ~50"
  fi
  texts=$(qv "SELECT count(DISTINCT text) FROM jobs WHERE api_key = 'bench-key' AND created_at >= '$K6_START'::timestamptz" | tr -d '[:space:]')
  [ "$texts" = 8 ] && pass "AC2 fixed text set: 8 distinct texts" || fail "AC2 distinct texts = '$texts', expected 8"

  # Drain, then report.js for the k6 window agrees with the DB.
  drained=0
  for _ in $(seq 1 60); do
    left=$(qv "SELECT count(*) FROM jobs WHERE created_at >= '$K6_START'::timestamptz AND status IN ('queued','processing')" | tr -d '[:space:]')
    [ "$left" = 0 ] && { drained=1; break; }
    sleep 2
  done
  [ "$drained" = 1 ] && pass "k6 jobs drained" || fail "k6 jobs not drained after 120 s ($left left)"
  if node scripts/report.js "$K6_START" >"$TMP/rk.out" 2>"$TMP/rk.err"; then
    cat "$TMP/rk.out"
    rjobs=$(sed -n 's/^jobs: //p' "$TMP/rk.out")
    djobs=$(qv "SELECT count(*) FROM jobs WHERE status = 'done' AND created_at >= '$K6_START'::timestamptz" | tr -d '[:space:]')
    [ "$rjobs" = "$djobs" ] && pass "report.js jobs for k6 window ($rjobs) matches DB" \
      || fail "report.js jobs '$rjobs' vs DB '$djobs' for k6 window"
  else
    fail "report.js for k6 window failed: $(cat "$TMP/rk.err")"
  fi
fi

# Bad RATE: k6 throws in init and sends nothing
before=$(qv "SELECT count(*) FROM jobs WHERE api_key = 'bench-key'" | tr -d '[:space:]')
if k6 run -e RATE=abc -e DURATION=5s scripts/load.k6.js >"$TMP/k6bad.out" 2>&1; then
  fail "k6 with RATE=abc exited 0"
else
  pass "k6 with RATE=abc exits non-zero"
fi
k6 run -e RATE=5 scripts/load.k6.js >"$TMP/k6bad2.out" 2>&1 && fail "k6 without DURATION exited 0" \
  || pass "k6 without DURATION exits non-zero"
after=$(qv "SELECT count(*) FROM jobs WHERE api_key = 'bench-key'" | tr -d '[:space:]')
[ "$before" = "$after" ] && pass "bad k6 settings sent no jobs" || fail "bad k6 settings created $((after - before)) jobs"

# ---------------------------------------------------------------------------
# AC3: bench/results.csv has rows A to G with real jobs_per_sec, p50_ms, p99_ms
# ---------------------------------------------------------------------------
cat bench/results.csv
node - bench/results.csv <<'EOF' >"$TMP/csv.out" 2>&1
const fs = require('fs');
const lines = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter((l) => l !== '');
const parse = (l) => { const out = []; let cur = '', q = false;
  for (const c of l) { if (c === '"') q = !q; else if (c === ',' && !q) { out.push(cur); cur = ''; } else cur += c; }
  out.push(cur); return out; };
const want = 'run,workers,max_batch_size,max_batch_wait_ms,rate,duration,start_time,jobs,jobs_per_sec,p50_ms,p95_ms,p99_ms,k6_checks_failed,k6_dropped_iterations,cpu,hw_ncpu,hw_memsize,docker_ncpu,docker_memtotal,notes';
let ok = true; const say = (p, m) => { console.log(`${p ? 'PASS' : 'FAIL'}: AC3 ${m}`); if (!p) ok = false; };
say(lines[0] === want, 'header matches design columns');
const cols = want.split(',');
const rows = lines.slice(1).map(parse).map((v) => Object.fromEntries(cols.map((c, i) => [c, v[i]])));
say(rows.length === 7, `7 data rows (got ${rows.length})`);
say(rows.map((r) => r.run).join('') === 'ABCDEFG', `runs A..G in order (got ${rows.map((r) => r.run).join('')})`);
const plan = { A: [1, 1, 60], B: [2, 1, 60], C: [4, 1, 60], D: [1, 16, 60], E: [2, 16, 60], F: [4, 16, 60], G: [2, 16, 5] };
const num = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;
const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
for (const r of rows) {
  const p = plan[r.run];
  say(r.jobs_per_sec !== '' && num.test(r.jobs_per_sec) && Number(r.jobs_per_sec) > 0, `${r.run} jobs_per_sec '${r.jobs_per_sec}' non-empty positive number`);
  say(r.p50_ms !== '' && num.test(r.p50_ms) && Number(r.p50_ms) > 0, `${r.run} p50_ms '${r.p50_ms}' non-empty positive number`);
  say(r.p99_ms !== '' && num.test(r.p99_ms) && Number(r.p99_ms) > 0, `${r.run} p99_ms '${r.p99_ms}' non-empty positive number`);
  say(num.test(r.p95_ms ?? '') && /^\d+$/.test(r.jobs ?? ''), `${r.run} jobs and p95_ms numeric`);
  say(Number(r.p50_ms) <= Number(r.p95_ms) && Number(r.p95_ms) <= Number(r.p99_ms), `${r.run} p50 <= p95 <= p99`);
  say(iso.test(r.start_time ?? ''), `${r.run} start_time is ISO 8601`);
  if (p) say(Number(r.workers) === p[0] && Number(r.max_batch_size) === p[1] && Number(r.rate) === p[2] && r.duration === '60s',
    `${r.run} settings workers=${r.workers} size=${r.max_batch_size} rate=${r.rate} duration=${r.duration} match the plan`);
  say(r.cpu === 'Apple M2' && r.hw_ncpu === '8' && r.hw_memsize === '8589934592' && r.docker_ncpu === '8' && r.docker_memtotal === '7239725056',
    `${r.run} machine details recorded`);
  say(/^\d+$/.test(r.k6_checks_failed ?? ''), `${r.run} k6_checks_failed recorded ('${r.k6_checks_failed}')`);
}
process.exit(ok ? 0 : 1);
EOF
rc=$?
cat "$TMP/csv.out"
[ "$rc" = 0 ] || FAIL=1
[ -f bench/results-attempt1.csv ] && pass "bench/results-attempt1.csv kept" || fail "bench/results-attempt1.csv missing"

# Real numbers: re-running report.js for a run's start time cannot match exactly later
# (more jobs since), so check run G's jobs is not more than the DB done count since its start.
G_START=$(awk -F, '$1=="G"{print $7}' bench/results.csv)
G_JOBS=$(awk -F, '$1=="G"{print $8}' bench/results.csv)
if [ -n "$G_START" ]; then
  gdb=$(qv "SELECT count(*) FROM jobs WHERE status = 'done' AND created_at >= '$G_START'::timestamptz" | tr -d '[:space:]')
  [ -n "$gdb" ] && [ "$G_JOBS" -le "$gdb" ] && pass "run G jobs ($G_JOBS) <= DB done count since its start ($gdb)" \
    || fail "run G jobs '$G_JOBS' vs DB done count since its start '$gdb'"
fi

# ---------------------------------------------------------------------------
# docker-compose.yml: worker MAX_BATCH_SIZE comes from the shell (:? form)
# ---------------------------------------------------------------------------
grep -Eq 'MAX_BATCH_SIZE: \$\{MAX_BATCH_SIZE:\?[^}]+\}' docker-compose.yml \
  && pass "compose uses \${MAX_BATCH_SIZE:?...}" || fail "compose lacks \${MAX_BATCH_SIZE:?...}"
MAX_BATCH_SIZE=7 docker compose config worker >"$TMP/cfg7.yml" 2>"$TMP/cfg7.err" || true
grep -Eq "MAX_BATCH_SIZE: \"?7\"?$" "$TMP/cfg7.yml" \
  && pass "shell MAX_BATCH_SIZE=7 reaches worker environment" || fail "shell MAX_BATCH_SIZE=7 not in worker environment"
grep -Eq 'DATABASE_URL: ' "$TMP/cfg7.yml" && grep -Eq 'RABBITMQ_URL: ' "$TMP/cfg7.yml" && grep -Eq 'REDIS_URL: ' "$TMP/cfg7.yml" \
  && pass "worker still gets the shared app-env URLs" || fail "worker lost app-env URLs"
MAX_BATCH_SIZE=7 docker compose config api 2>/dev/null | grep -Eq 'MAX_BATCH_SIZE: "?7"?$' \
  && fail "api environment also got the shell MAX_BATCH_SIZE" || pass "api environment not changed by the shell MAX_BATCH_SIZE"
# Missing everywhere: compose refuses with the :? message (temp env file without the line; never printed)
grep -v '^MAX_BATCH_SIZE=' .env >"$TMP/env.nobatch"
if env -u MAX_BATCH_SIZE docker compose --env-file "$TMP/env.nobatch" config worker >/dev/null 2>"$TMP/cfgx.err"; then
  fail "compose config succeeded with MAX_BATCH_SIZE unset"
else
  grep -q 'MAX_BATCH_SIZE must be set' "$TMP/cfgx.err" \
    && pass "compose refuses when MAX_BATCH_SIZE is unset (:? message)" \
    || fail "compose failed without the MAX_BATCH_SIZE message"
fi
rm -f "$TMP/env.nobatch"

# .env unchanged
[ "$(shasum -a 256 .env | cut -d' ' -f1)" = "$ENV_SUM" ] && pass ".env unchanged" || fail ".env changed"

echo
if [ "$FAIL" = 0 ]; then echo "ALL CHECKS PASSED"; else echo "FAILED"; fi
exit "$FAIL"
