#!/usr/bin/env bash
# Verify f10-3: README sections and design decisions.
# Acceptance criteria from specs/f10-3/spec.md and the Verification section of specs/f10-3/design.md.
# Static checks only: no server, no containers, no curl, no network.
# Tests README.md as it is on disk now (working tree), and compares Rollback with main.
set -u

cd "$(dirname "$0")/../.."

# --- CLAUDE.md Shell setup (defined for consistency; not used: this script is static) ---
API=http://localhost:3000; CT='Content-Type: application/json'; H='X-API-Key: demo-key-1'
B='{"text":"Delivery was fast and the product works great"}'
q() { docker compose exec -T postgres psql -U app -d inference -c "$1"; }
post() { curl -s -H "$CT" -H "$H" -d "$B" "$API/jobs"; }
hcode() { curl -s -o /dev/null -w '%{http_code}\n' -H "$CT" -H "$H" -d "$B" "$API/jobs"; }
jid() { node -pe 'JSON.parse(require("fs").readFileSync(0)).jobId'; }
# -----------------------------------------------------------------------------------------

FAIL=0
pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; FAIL=1; }

R=README.md
CSV=bench/results.csv
REVIEW=specs/f8-3/review.md

for f in "$R" "$CSV" "$REVIEW"; do
  [ -f "$f" ] || { echo "FAIL: $f missing"; exit 1; }
done

# Section body: lines after "## <name>" up to the next "## " heading.
section() {
  awk -v h="## $1" '
    $0 == h { on = 1; next }
    on && /^## / { exit }
    on { print }
  ' "$R"
}

# 1. "## " headings in order, Rollback last.
EXPECTED=$'Live\nArchitecture\nHow failure recovery works\nBenchmarks\nDesign decisions and trade-offs\nWhat I\'d do next\nAPI examples\nQuickstart\nRollback'
ACTUAL=$(grep -n '^## ' "$R" | sed 's/^[0-9]*:## //')
if [ "$ACTUAL" = "$EXPECTED" ]; then
  pass "## headings in order, Rollback last"
else
  fail "## headings differ. Got:"; echo "$ACTUAL" | sed 's/^/    /'
fi

# 2. Exactly six ### headings, the six decisions, each followed within 2 lines by text.
EXP_DEC=$'Write to the DB before publishing\nOne message per job\nAck after the DB commit\nIdempotent result write\nStateless workers\nOne PyTorch thread per worker'
ACT_DEC=$(grep '^### ' "$R" | sed 's/^### //')
if [ "$ACT_DEC" = "$EXP_DEC" ]; then
  pass "exactly six ### decision headings with the spec names, in order"
else
  fail "### headings differ. Got:"; echo "$ACT_DEC" | sed 's/^/    /'
fi
DEC_SEC=$(section 'Design decisions and trade-offs')
OUTSIDE=$(grep -c '^### ' "$R"); INSIDE=$(printf '%s\n' "$DEC_SEC" | grep -c '^### ')
[ "$OUTSIDE" = "$INSIDE" ] && pass "all ### headings are inside Design decisions" \
  || fail "### headings outside Design decisions ($INSIDE of $OUTSIDE inside)"
NOTEXT=$(awk '
  /^### / { if (pend) print h; h = $0; pend = 1; n = 0; next }
  pend { n++; if ($0 ~ /[^[:space:]]/ && $0 !~ /^#/) pend = 0; else if (n >= 2) { print h; pend = 0 } }
  END { if (pend) print h }
' "$R")
[ -z "$NOTEXT" ] && pass "every ### heading has text within 2 lines" \
  || { fail "### headings without text within 2 lines:"; echo "$NOTEXT" | sed 's/^/    /'; }
if printf '%s\n' "$DEC_SEC" | grep -q '^\*\*Accepted trade-off:\*\*'; then
  pass "bold 'Accepted trade-off:' paragraph in Design decisions"
else
  fail "no bold 'Accepted trade-off:' paragraph in Design decisions"
fi
if printf '%s\n' "$DEC_SEC" | grep -q 'every job in that batch loses one attempt'; then
  pass "accepted trade-off describes the whole-batch attempt loss"
else
  fail "accepted trade-off does not describe the whole-batch attempt loss"
fi

# 3. No keys, no demo/video link.
N=$(grep -c 'demo-key-1\|bench-key' "$R")
[ "$N" = 0 ] && pass "no demo-key-1 or bench-key in README" || fail "README contains a key ($N lines)"
if grep -Eiq 'youtube\.com|youtu\.be|loom\.com|vimeo\.com|\.mp4|\.mov|\.webm|asciinema|\[[^]]*(demo|video)[^]]*\]\(' "$R"; then
  fail "README contains a demo/video link"; grep -Ein 'youtube\.com|youtu\.be|loom\.com|vimeo\.com|\.mp4|\.mov|\.webm|asciinema|\[[^]]*(demo|video)[^]]*\]\(' "$R" | sed 's/^/    /'
else
  pass "no demo/video link"
fi

# 4. Architecture image, live link, chart, attempt1 CSV.
grep -qxF '![Architecture diagram](docs/architecture.png)' "$R" && pass "architecture image line present" \
  || fail "no '![Architecture diagram](docs/architecture.png)' line"
if [ -f docs/architecture.png ]; then
  pass "docs/architecture.png exists"
  SIG=$(head -c 8 docs/architecture.png | od -An -tx1 | tr -d ' \n')
  [ "$SIG" = 89504e470d0a1a0a ] && pass "docs/architecture.png starts with the PNG signature" \
    || fail "docs/architecture.png does not start with the PNG signature (got $SIG)"
else
  fail "docs/architecture.png missing on disk"
fi
grep -q '^```mermaid' "$R" && fail "README still has a mermaid block" || pass "no mermaid block"
LIVE=$(section 'Live')
printf '%s\n' "$LIVE" | grep -qF 'https://52-66-244-193.sslip.io' && pass "live link in Live section" || fail "live link missing from Live section"
printf '%s\n' "$LIVE" | grep -q '/health' && printf '%s\n' "$LIVE" | grep -q '/jobs' \
  && pass "Live section mentions /health and /jobs" || fail "Live section lacks /health or /jobs"
grep -qF '![Benchmark chart](bench/chart.png)' "$R" && pass "bench/chart.png embedded" || fail "bench/chart.png not embedded"
[ -f bench/chart.png ] && pass "bench/chart.png exists" || fail "bench/chart.png missing on disk"
grep -qF 'bench/results-attempt1.csv' "$R" && pass "mentions bench/results-attempt1.csv" || fail "does not mention bench/results-attempt1.csv"

# 5. Benchmark rows A-G vs bench/results.csv (rounded: jobs/s 1 dp, latencies whole ms half up).
BENCH_OUT=$(node - "$R" "$CSV" <<'EOF'
const fs = require('fs');
const [readme, csvPath] = process.argv.slice(2);
function parseCsv(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const out = []; let cur = ''; let q = false;
    for (const ch of line) {
      if (ch === '"') q = !q;
      else if (ch === ',' && !q) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur); rows.push(out);
  }
  return rows;
}
const rows = parseCsv(fs.readFileSync(csvPath, 'utf8'));
const hdr = rows.shift();
const col = (r, n) => r[hdr.indexOf(n)];
const halfUp = (x, d) => { const m = 10 ** d; return (Math.floor(Number(x) * m + 0.5 + 1e-9) / m).toFixed(d); };
const table = {};
for (const line of fs.readFileSync(readme, 'utf8').split('\n')) {
  const m = line.match(/^\|\s*([A-G])\s*\|(.*)\|\s*$/);
  if (m) table[m[1]] = m[2].split('|').map(s => s.trim());
}
let bad = 0;
const runs = rows.map(r => col(r, 'run'));
for (const r of rows) {
  const run = col(r, 'run');
  const exp = [
    col(r, 'workers'), col(r, 'max_batch_size'), col(r, 'rate'), col(r, 'duration'),
    col(r, 'jobs'), halfUp(col(r, 'jobs_per_sec'), 1),
    halfUp(col(r, 'p50_ms'), 0), halfUp(col(r, 'p95_ms'), 0), halfUp(col(r, 'p99_ms'), 0),
    col(r, 'k6_dropped_iterations'),
  ];
  const got = table[run];
  if (!got) { console.log(`FAIL: README has no table row for run ${run}`); bad = 1; continue; }
  if (JSON.stringify(got) === JSON.stringify(exp)) console.log(`PASS: benchmark row ${run} matches CSV`);
  else { console.log(`FAIL: benchmark row ${run}: README ${got.join(',')} vs CSV ${exp.join(',')}`); bad = 1; }
}
for (const k of Object.keys(table)) if (!runs.includes(k)) { console.log(`FAIL: README row ${k} not in CSV`); bad = 1; }
if (runs.join('') !== 'ABCDEFG') { console.log(`FAIL: CSV runs are ${runs.join('')}, expected ABCDEFG`); bad = 1; }
process.exit(bad);
EOF
)
BENCH_RC=$?
echo "$BENCH_OUT"
[ "$BENCH_RC" = 0 ] || FAIL=1

BSEC=$(section 'Benchmarks')
for s in 'Apple M2' 'same machine' 'bench/results.csv' \
  'Worker count was not verified for runs A, B, C, E and F' \
  'Why more workers did not help without batching is unknown' \
  'mostly queue wait' 'run-to-run noise' 'counts every client'; do
  printf '%s\n' "$BSEC" | grep -qF "$s" && pass "Benchmarks mentions '$s'" || fail "Benchmarks lacks '$s'"
done

# 6. Chaos numbers match specs/f8-3/review.md.
RLINE=$(grep -m1 'done [0-9]*/[0-9]*' "$REVIEW")
if [ -z "$RLINE" ]; then
  fail "no saved chaos line in $REVIEW"
else
  rv() { printf '%s\n' "$RLINE" | sed -nE "s/.*$1 ([0-9/]+).*/\1/p"; }
  R_DONE=$(rv 'done'); R_TWICE=$(rv 'written twice'); R_ZERO=$(rv 'written zero')
  R_FAILED=$(rv 'failed'); R_SUM=$(rv 'SUM\(attempts\)')
  R_EXIT=$(printf '%s\n' "$RLINE" | sed -nE 's/.*exit=([0-9]+).*/\1/p')
  CHAOS=$(section 'How failure recovery works')
  chk() {
    if printf '%s\n' "$CHAOS" | grep -qxF -- "$1"; then pass "chaos output line '$1' matches review.md"
    else fail "chaos output line '$1' (from review.md) not in README"; fi
  }
  chk "- done $R_DONE"; chk "- failed $R_FAILED"; chk "- written twice $R_TWICE"
  chk "- written zero $R_ZERO"; chk "- SUM(attempts) $R_SUM"; chk "- exit=$R_EXIT"
  [ "$R_DONE" = "1000/1000" ] && [ "$R_TWICE" = 0 ] && [ "$R_SUM" = 1022 ] \
    && pass "review.md values are 1000/1000, written twice 0, SUM 1022" \
    || fail "review.md values unexpected: done=$R_DONE twice=$R_TWICE sum=$R_SUM"
  # Every other chaos number cited in README matches.
  DEC_1022=$(printf '%s\n' "$DEC_SEC" | grep -c "$R_SUM attempts for 1000 jobs")
  [ "$DEC_1022" -ge 1 ] && pass "Design decisions cites $R_SUM attempts for 1000 jobs" \
    || fail "Design decisions does not cite $R_SUM attempts for 1000 jobs"
  STRAY=$(grep -oE '[0-9]{3,4} attempts' "$R" | grep -v "^$R_SUM attempts" || true)
  [ -z "$STRAY" ] && pass "no other attempt totals cited" || fail "unexpected attempt totals: $STRAY"
fi

# 7. Every file path named under Design decisions exists.
PATHS=$(printf '%s\n' "$DEC_SEC" | grep -oE '`[A-Za-z0-9_./-]+`' | tr -d '`' \
  | grep -E '/|\.(js|py|yml|yaml|json|sh|md|csv|png)$' | sort -u)
if [ -z "$PATHS" ]; then
  fail "no file paths found under Design decisions"
else
  while IFS= read -r p; do
    [ -e "$p" ] && pass "path exists: $p" || fail "path missing: $p"
  done <<< "$PATHS"
fi

# 8. Rollback section unchanged versus main.
MAIN_RB=$(git show main:README.md 2>/dev/null | awk '/^## Rollback$/{on=1} on && /^## / && !/^## Rollback$/{exit} on{print}')
CUR_RB=$(awk '/^## Rollback$/{on=1} on && /^## / && !/^## Rollback$/{exit} on{print}' "$R")
if [ -z "$MAIN_RB" ]; then
  fail "could not read Rollback section from main:README.md"
elif [ "$MAIN_RB" = "$CUR_RB" ]; then
  pass "Rollback section unchanged versus main"
else
  fail "Rollback section differs from main:"; diff <(echo "$MAIN_RB") <(echo "$CUR_RB") | sed 's/^/    /'
fi

if [ "$FAIL" = 0 ]; then echo "ALL PASS"; exit 0; else echo "FAILED"; exit 1; fi
