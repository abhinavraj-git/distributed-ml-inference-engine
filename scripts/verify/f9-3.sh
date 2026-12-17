#!/usr/bin/env bash
# Verify f9-3: deploy workflow, /health deploy field, README Rollback.
# Acceptance criteria from specs/f9-3/spec.md.
#
# Always run (pre-merge): static checks on .github/workflows/deploy.yml, health.js, README.md,
#   the health Jest test, and the scope check.
# VM_IP=<ip>      AC3 over ssh (ls -l only; .env is never read or printed). Skipped when unset.
# POST_MERGE=1    AC1, AC2, AC4, AC5. Needs H='X-API-Key: <prod key>' in the environment
#                 (the CLAUDE.md demo key is not accepted). Optional: SHA (defaults to origin/main),
#                 GITHUB_TOKEN (for the Actions/GHCR API when gh is not logged in),
#                 HEALTH_WAIT (seconds, default 300).
# Secrets (H, tokens, .env) are never printed.
set -u

cd "$(dirname "$0")/../.."

ENV_H="${H:-}"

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
skip() { echo "SKIP: $1"; }

WF=.github/workflows/deploy.yml
DOMAIN=52-66-244-193.sslip.io
OWNER=abhinavraj-git
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# ---------- Workflow (static) ----------
[ -f "$WF" ] && pass "$WF exists" || { fail "$WF missing"; echo "FAILED"; exit 1; }

if python3 - "$WF" >"$TMP/wf.out" 2>&1 <<'PY'
import sys, yaml
wf = yaml.safe_load(open(sys.argv[1]))
errs = []
def chk(cond, msg):
    if not cond: errs.append(msg)
SHA = "${{ github.event.workflow_run.head_sha }}"
MODEL = "MODEL_NAME=distilbert/distilbert-base-uncased-finetuned-sst-2-english"
on = wf.get("on", wf.get(True))
chk(wf.get("name") == "Deploy", "workflow name is not Deploy")
wr = (on or {}).get("workflow_run") or {}
chk(list(on.keys()) == ["workflow_run"], "trigger is not only workflow_run")
chk(wr.get("workflows") == ["CI"], "workflow_run.workflows != [CI]")
chk(wr.get("types") == ["completed"], "workflow_run.types != [completed]")
chk(wr.get("branches") == ["main"], "workflow_run.branches != [main]")
chk(wf.get("permissions") == {"contents": "read"}, "top-level permissions != contents: read")
chk(wf.get("concurrency") == {"group": "deploy", "cancel-in-progress": False}, "concurrency wrong")
jobs = wf.get("jobs") or {}
chk(sorted(jobs) == ["build-push", "deploy"], "jobs are not build-push and deploy")
bp = jobs.get("build-push", {})
chk(bp.get("if") == "github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push'",
    "build-push guard wrong")
chk(bp.get("permissions") == {"contents": "read", "packages": "write"}, "build-push permissions wrong")
steps = bp.get("steps") or []
uses = [s.get("uses") for s in steps]
chk(uses[:3] == ["actions/checkout@v7", "docker/setup-buildx-action@v4", "docker/login-action@v4"], "build-push setup steps wrong: %r" % uses[:3])
co = steps[0].get("with", {}) if steps else {}
chk(co.get("ref") == SHA, "checkout ref is not head_sha")
lg = next((s.get("with", {}) for s in steps if s.get("uses") == "docker/login-action@v4"), {})
chk(lg == {"registry": "ghcr.io", "username": "${{ github.actor }}", "password": "${{ secrets.GITHUB_TOKEN }}"}, "login-action inputs wrong")
bps = [s.get("with", {}) for s in steps if s.get("uses") == "docker/build-push-action@v7"]
chk(len(bps) == 2, "expected two docker/build-push-action@v7 steps")
by_ctx = {b.get("context"): b for b in bps}
for name, ctx in (("ie-api", "./api"), ("ie-worker", "./worker")):
    b = by_ctx.get(ctx)
    if not b:
        errs.append("no build step with context " + ctx); continue
    chk(b.get("platforms") == "linux/amd64", name + " platforms != linux/amd64")
    chk(b.get("push") is True, name + " push != true")
    tags = [t.strip() for t in str(b.get("tags", "")).splitlines() if t.strip()]
    chk(sorted(tags) == sorted(["ghcr.io/abhinavraj-git/%s:%s" % (name, SHA), "ghcr.io/abhinavraj-git/%s:latest" % name]),
        name + " tags wrong: %r" % tags)
api = by_ctx.get("./api", {}); wk = by_ctx.get("./worker", {})
chk("build-args" not in api, "ie-api has build-args but api/Dockerfile declares no ARG")
chk([a.strip() for a in str(wk.get("build-args", "")).splitlines() if a.strip()] == [MODEL], "ie-worker build-args wrong")
for s in steps:
    w = s.get("with", {})
    chk("github.sha" not in str(w), "a build-push step uses github.sha")
dp = jobs.get("deploy", {})
chk(dp.get("needs") == "build-push" or dp.get("needs") == ["build-push"], "deploy needs != build-push")
dsteps = dp.get("steps") or []
chk(len(dsteps) == 1 and dsteps[0].get("uses") == "appleboy/ssh-action@v1", "deploy step is not appleboy/ssh-action@v1")
d = dsteps[0] if dsteps else {}
dw = d.get("with", {})
chk(dw.get("host") == "${{ secrets.VM_HOST }}", "host not secrets.VM_HOST")
chk(dw.get("username") == "${{ secrets.VM_USER }}", "username not secrets.VM_USER")
chk(dw.get("key") == "${{ secrets.VM_SSH_KEY }}", "key not secrets.VM_SSH_KEY")
chk(dw.get("envs") == "TAG,DOMAIN", "envs != TAG,DOMAIN")
chk(d.get("env") == {"TAG": SHA, "DOMAIN": "${{ secrets.DOMAIN }}"}, "deploy env TAG/DOMAIN wrong")
script = [l.strip() for l in str(dw.get("script", "")).splitlines()]
body = [l for l in script if l and not l.startswith("#")]
want = ["set -eu", "cd ~/app", "export TAG",
        "docker compose --env-file .env -f docker-compose.prod.yml pull",
        "docker compose --env-file .env -f docker-compose.prod.yml up -d --scale worker=1"]
chk(body[:5] == want, "deploy script prefix wrong: %r" % body[:5])
txt = "\n".join(body)
chk("for i in $(seq 1 30); do" in txt, "health gate is not 30 tries")
chk('curl -fsS --max-time 10 "https://$DOMAIN/health"' in txt, "health gate curl wrong")
chk("sleep 10" in txt, "health gate does not sleep 10")
chk("exit 0" in txt and body[-1] == "exit 1", "health gate does not exit 0 on success / exit 1 at end")
chk("set -x" not in txt and "-x" not in [w for l in body for w in l.split()], "set -x present")
for l in body:
    if l.startswith("echo") and any(k in l for k in ("$DOMAIN", "$TAG", "secrets.", "KEY", "PASS")):
        errs.append("echo of a secret/env value: " + l)
chk("secrets." not in str(dw.get("script", "")), "secrets referenced inside script")
chk("--scale worker=1" in txt and txt.count("up -d") == txt.count("--scale worker=1"), "an up -d without --scale worker=1")
print("\n".join(errs))
sys.exit(1 if errs else 0)
PY
then pass "deploy.yml structure matches spec/tasks"
else cat "$TMP/wf.out"; fail "deploy.yml structure"
fi
grep -n -E 'set -x|set -[a-z]*x' "$WF" | grep -v -E '^[0-9]+:[[:space:]]*#' && fail "deploy.yml contains set -x" || pass "no set -x in deploy.yml"
grep -n -i -E '(BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]|github_pat_)' "$WF" && fail "deploy.yml contains a literal secret" || pass "no literal secret in deploy.yml"
grep -q '52-66-244-193' "$WF" && fail "domain hardcoded in deploy.yml (must come from secrets.DOMAIN)" || pass "domain not hardcoded in deploy.yml"

# Build ARGs match the Dockerfiles.
api_args=$(grep -E '^ARG ' api/Dockerfile | awk '{print $2}' | cut -d= -f1 | sort | tr '\n' ' ')
wk_args=$(grep -E '^ARG ' worker/Dockerfile | awk '{print $2}' | cut -d= -f1 | sort | tr '\n' ' ')
[ -z "$api_args" ] && pass "api/Dockerfile declares no ARG" || fail "api/Dockerfile declares ARGs ($api_args) not passed"
[ "$wk_args" = "MODEL_NAME " ] && pass "worker/Dockerfile ARG is only MODEL_NAME" || fail "worker/Dockerfile ARGs: $wk_args"

# ---------- health.js (static) ----------
HJ=api/src/routes/health.js
grep -q "^      deploy: 'f9-3',$" "$HJ" && pass "health.js has deploy: 'f9-3'" || fail "health.js missing deploy: 'f9-3'"
[ "$(grep -c "deploy:" "$HJ")" = 1 ] && pass "deploy field appears once" || fail "deploy field count != 1"
awk '/res\.status\(healthy/{g=1} g{print} g&&/\}\);/{exit}' "$HJ" | tr -d ' \n' | grep -q "status:healthy?'ok':'error',postgres,redis,rabbitmq,deploy:'f9-3',})" \
  && pass "res.json keeps status/postgres/redis/rabbitmq, deploy after rabbitmq" || fail "res.json shape changed"
hj_diff=$(git diff main -- "$HJ" | grep -E '^[-+][^-+]' || true)
[ "$hj_diff" = "+      deploy: 'f9-3'," ] && pass "health.js diff vs main is only the deploy line" || { echo "$hj_diff"; fail "health.js diff vs main has other changes"; }

# ---------- Jest health test ----------
if (cd api && npx jest tests/health.test.js >"$TMP/jest.out" 2>&1); then
  pass "api/tests/health.test.js passes"
else
  tail -n 40 "$TMP/jest.out"; fail "api/tests/health.test.js failed"
fi

# ---------- README Rollback ----------
RB='cd ~/app && export TAG=<previous-sha> && docker compose --env-file .env -f docker-compose.prod.yml pull && docker compose --env-file .env -f docker-compose.prod.yml up -d --scale worker=1'
[ "$(grep -c '^## Rollback$' README.md)" = 1 ] && pass "README has one ## Rollback section" || fail "README ## Rollback section missing or duplicated"
sect=$(awk '/^## Rollback$/{g=1;next} g&&/^## /{exit} g' README.md)
echo "$sect" | grep -qxF "$RB" && pass "Rollback has the exact one-line redeploy command" || fail "Rollback command missing or different"
echo "$sect" | grep -q 'Actions tab' && pass "Rollback mentions re-running from the Actions tab" || fail "Rollback has no Actions tab note"
[ "$(echo "$sect" | grep -c '^```')" = 2 ] && pass "Rollback has one code block" || fail "Rollback code block count wrong"
rd=$(git diff main -- README.md | grep -E '^-[^-]' || true)
[ -z "$rd" ] && pass "README: no existing lines removed" || { echo "$rd"; fail "README: existing lines removed"; }

# ---------- Scope ----------
changed=$( { git diff --name-only main...HEAD; git status --porcelain --untracked-files=all | cut -c4-; } | sort -u)
bad=$(echo "$changed" | grep -v -E '^(\.github/workflows/deploy\.yml|api/src/routes/health\.js|README\.md|api/tests/health\.test\.js|scripts/verify/f9-3\.sh|PROGRESS\.md|specs/f9-3/.*)$' | grep . || true)
[ -z "$bad" ] && pass "only in-scope files changed" || { echo "$bad"; fail "out-of-scope files changed"; }

# ---------- AC3: VM ~/app (needs VM_IP) ----------
if [ -n "${VM_IP:-}" ]; then
  SSH="ssh -o BatchMode=yes -o ConnectTimeout=10 ubuntu@$VM_IP"
  if perm=$($SSH 'ls -l ~/app/.env' 2>&1); then
    mode=$(echo "$perm" | awk '{print $1}')
    echo "~/app/.env mode: $mode"
    case "$mode" in -rw-------*) pass "AC3: ~/app/.env is -rw-------" ;; *) fail "AC3: ~/app/.env mode is $mode" ;; esac
  else
    echo "$perm" | grep -v -i 'key' ; fail "AC3: ssh ls -l ~/app/.env failed"
  fi
  for f in docker-compose.prod.yml Caddyfile; do
    $SSH "test -f ~/app/$f" 2>/dev/null && pass "VM ~/app/$f exists" || fail "VM ~/app/$f missing"
  done
  if $SSH 'grep -q "^DOMAIN=52-66-244-193.sslip.io$" ~/app/.env' 2>/dev/null; then
    pass "VM .env sets DOMAIN=$DOMAIN (checked without printing)"
  else
    fail "VM .env has no DOMAIN=$DOMAIN line"
  fi
  dns=$(dig +short "$DOMAIN" 2>/dev/null | tail -n1)
  [ "$dns" = "$VM_IP" ] && pass "$DOMAIN resolves to VM_IP" || fail "$DOMAIN resolves to '$dns', not VM_IP"
else
  skip "AC3 and VM checks (VM_IP not set)"
fi

# ---------- Post-merge: AC1, AC2, AC4, AC5 ----------
if [ "${POST_MERGE:-0}" = 1 ]; then
  REPO=$(git remote get-url origin | sed -E 's#^(https://github\.com/|git@github\.com:)##; s#\.git$##')
  SHA=${SHA:-$(git ls-remote origin refs/heads/main 2>/dev/null | cut -f1)}
  [ -n "$SHA" ] || fail "post-merge: could not resolve SHA (set SHA=<main sha>)"
  echo "post-merge SHA: $SHA"
  gh_api() {
    if gh auth status >/dev/null 2>&1; then gh api "$1"
    elif [ -n "${GITHUB_TOKEN:-}" ]; then curl -fsS -H "Authorization: Bearer $GITHUB_TOKEN" -H 'Accept: application/vnd.github+json' "https://api.github.com/$1"
    else curl -fsS -H 'Accept: application/vnd.github+json' "https://api.github.com/$1"
    fi
  }

  # AC1: latest Deploy run succeeded after CI, for this SHA.
  if gh_api "repos/$REPO/actions/workflows/deploy.yml/runs?branch=main&per_page=1" >"$TMP/runs.json" 2>/dev/null; then
    read -r st concl hs ev < <(node -e '
      const r=JSON.parse(require("fs").readFileSync(process.argv[1])).workflow_runs[0]||{};
      console.log([r.status,r.conclusion,r.head_sha,r.event].join(" "));' "$TMP/runs.json")
    echo "latest Deploy run: status=$st conclusion=$concl event=$ev head_sha=$hs"
    [ "$st" = completed ] && [ "$concl" = success ] && pass "AC1: latest Deploy run succeeded" || fail "AC1: latest Deploy run not successful"
    [ "$ev" = workflow_run ] && pass "AC1: Deploy run triggered by workflow_run (after CI)" || fail "AC1: Deploy run event is $ev"
    [ "$hs" = "$SHA" ] && pass "AC1: Deploy run is for $SHA" || fail "AC1: Deploy run head_sha differs from SHA"
  else
    fail "AC1: could not read Deploy runs (log in gh or set GITHUB_TOKEN)"
  fi

  # AC2: GHCR images have the SHA and latest tags.
  for img in ie-api ie-worker; do
    for tag in "$SHA" latest; do
      ref="ghcr.io/$OWNER/$img:$tag"
      if docker buildx imagetools inspect "$ref" >"$TMP/inspect.out" 2>&1; then
        grep -q 'linux/amd64' "$TMP/inspect.out" && pass "AC2: $ref exists (linux/amd64)" || pass "AC2: $ref exists"
      elif [ -n "${VM_IP:-}" ] && ssh -o BatchMode=yes -o ConnectTimeout=10 "ubuntu@$VM_IP" "docker manifest inspect $ref >/dev/null" 2>/dev/null; then
        pass "AC2: $ref exists (checked from VM)"
      else
        fail "AC2: $ref not found (private package? docker login ghcr.io locally or set VM_IP)"
      fi
    done
  done
  if [ -n "${VM_IP:-}" ]; then
    running=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "ubuntu@$VM_IP" "docker ps --format '{{.Image}}'" 2>/dev/null)
    for img in ie-api ie-worker; do
      echo "$running" | grep -qx "ghcr.io/$OWNER/$img:$SHA" && pass "VM runs $img:$SHA" || fail "VM is not running $img:$SHA"
    done
    nw=$(echo "$running" | grep -c "ghcr.io/$OWNER/ie-worker:")
    [ "$nw" = 1 ] && pass "VM runs exactly one worker (--scale worker=1)" || fail "VM runs $nw workers"
  fi

  # AC4: live /health 200 with "deploy":"f9-3" within HEALTH_WAIT seconds.
  wait_s=${HEALTH_WAIT:-300}; end=$(( $(date +%s) + wait_s )); ok=0
  while :; do
    code=$(curl -sS -o "$TMP/health.json" -w '%{http_code}' --max-time 10 "https://$DOMAIN/health" 2>/dev/null || true)
    if [ "$code" = 200 ] && grep -q '"deploy":"f9-3"' "$TMP/health.json"; then ok=1; break; fi
    [ "$(date +%s)" -ge "$end" ] && break
    sleep 10
  done
  cat "$TMP/health.json" 2>/dev/null; echo
  if [ "$ok" = 1 ]; then
    pass "AC4: https://$DOMAIN/health 200 with \"deploy\":\"f9-3\""
    grep -q '"status":"ok","postgres":"ok","redis":"ok","rabbitmq":"ok","deploy":"f9-3"' "$TMP/health.json" \
      && pass "AC4: live body is all ok plus deploy" || fail "AC4: live body shape differs"
    curl -fsS -o /dev/null "https://$DOMAIN/health" && pass "AC4: curl -fsS succeeds" || fail "AC4: curl -fsS failed"
  else
    fail "AC4: /health not 200 with deploy f9-3 within ${wait_s}s (last code $code)"
  fi

  # AC5: POST /jobs returns 202 with the production key from the environment.
  if [ -z "$ENV_H" ]; then
    fail "AC5: H not set in the environment (export H='X-API-Key: <prod key>')"
  elif [ "$ENV_H" = 'X-API-Key: demo-key-1' ] || echo "$ENV_H" | grep -q 'bench-key'; then
    fail "AC5: H is a dev key; the VM must not accept it"
  else
    code=$(curl -s -o "$TMP/post.json" -w '%{http_code}' -H "$CT" -H "$ENV_H" -d "$B" "https://$DOMAIN/jobs")
    [ "$code" = 202 ] && pass "AC5: POST https://$DOMAIN/jobs returns 202" || fail "AC5: POST /jobs returned $code"
    [ "$code" = 202 ] && node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1]));process.exit(/^[0-9a-f-]{36}$/.test(j.jobId)?0:1)' "$TMP/post.json" \
      && pass "AC5: response has a jobId" || [ "$code" != 202 ] || fail "AC5: 202 body has no jobId"
    dcode=$(curl -s -o /dev/null -w '%{http_code}' -H "$CT" -H 'X-API-Key: demo-key-1' -d "$B" "https://$DOMAIN/jobs")
    [ "$dcode" = 401 ] && pass "VM rejects demo-key-1 (401)" || fail "VM answered $dcode to demo-key-1 (expected 401)"
  fi
else
  skip "AC1, AC2, AC4, AC5 (post-merge; set POST_MERGE=1 after the Deploy run)"
fi

echo
[ "$FAIL" = 0 ] && { echo "ALL PASSED"; exit 0; } || { echo "FAILED"; exit 1; }
