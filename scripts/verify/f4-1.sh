#!/usr/bin/env bash
# Verify f4-1: worker model module (worker/model.py, worker/requirements.txt).
# Acceptance criteria from specs/f4-1/spec.md; unit checks from specs/f4-1/design.md.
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
SST2=distilbert/distilbert-base-uncased-finetuned-sst-2-english

# ---------- Files ----------
[ -f worker/model.py ] && pass "worker/model.py exists" || fail "worker/model.py missing"
[ -f worker/requirements.txt ] && pass "worker/requirements.txt exists" || fail "worker/requirements.txt missing"
grep -qiE '^torch' worker/requirements.txt 2>/dev/null && pass "requirements lists torch" || fail "requirements missing torch"
grep -qiE '^transformers' worker/requirements.txt 2>/dev/null && pass "requirements lists transformers" || fail "requirements missing transformers"

# ---------- Static rules ----------
if grep -qE '^\s*(import|from)\s+(pika|psycopg)' worker/model.py; then fail "model.py imports queue/db code"; else pass "model.py has no pika/psycopg"; fi
if grep -q 'set_num_threads' worker/model.py; then fail "model.py sets torch threads"; else pass "model.py has no thread settings"; fi

# ---------- Venv ----------
[ -x "$PY" ] || { fail "venv python missing at $PY"; echo "FAILED"; exit 1; }
"$PY" --version 2>&1 | grep -qE '^Python 3\.11\.' && pass "venv is Python 3.11" || fail "venv not Python 3.11"

# ---------- Unit checks with a fake transformers.pipeline (no real model load) ----------
UNIT_OUT=$(cd worker && env -u MODEL_NAME "$PY" - <<'EOF' 2>&1
import sys, types, os

calls = []
class FakePipe:
    def __init__(self):
        self.invocations = []
    def __call__(self, texts, **kw):
        self.invocations.append((list(texts), kw))
        return [{"label": "POSITIVE" if "good" in t else "NEGATIVE", "score": 0.5 + i / 100} for i, t in enumerate(texts)]

def fake_pipeline(*args, **kwargs):
    calls.append((args, kwargs))
    return FakePipe()

fake_tf = types.ModuleType("transformers")
fake_tf.pipeline = fake_pipeline
sys.modules["transformers"] = fake_tf

import model

results = []
def check(name, ok):
    results.append(ok)
    print(("PASS: " if ok else "FAIL: ") + name)

def reset():
    model._pipe = None
    calls.clear()

def raises(exc, fn):
    try:
        fn()
    except exc:
        return True
    except Exception as e:
        print("  got", type(e).__name__, e)
        return False
    return False

# import has no side effects
check("import does not build pipeline", calls == [] and model._pipe is None)

# load once across two predicts
reset(); os.environ["MODEL_NAME"] = "fake/model"
model.predict(["good"]); model.predict(["bad", "good"])
check("two predict calls build pipeline once", len(calls) == 1)
args, kwargs = calls[0] if calls else ((), {})
task = args[0] if args else kwargs.get("task")
check("pipeline task is text-classification", task == "text-classification")
check("pipeline model comes from MODEL_NAME", kwargs.get("model") == "fake/model" or (len(args) > 1 and args[1] == "fake/model"))
check("load() returns cached pipe", model.load() is model._pipe and len(calls) == 1)

# shape and order
reset()
out = model.predict(["good one", "bad one", "good two"])
check("one result per text", isinstance(out, list) and len(out) == 3)
check("labels in input order", [r["label"] for r in out] == ["POSITIVE", "NEGATIVE", "POSITIVE"])
check("each result has exactly label and score", all(set(r) == {"label", "score"} for r in out))
check("label is str, score is float", all(type(r["label"]) is str and type(r["score"]) is float for r in out))
check("scores in input order", [r["score"] for r in out] == [0.5, 0.51, 0.52])
check("pipeline called with truncation=True", model._pipe.invocations[-1][1].get("truncation") is True)

# empty list
reset()
check("predict([]) returns []", model.predict([]) == [])
check("predict([]) does not load", calls == [] and model._pipe is None)

# missing / empty MODEL_NAME
reset(); os.environ.pop("MODEL_NAME", None)
check("unset MODEL_NAME raises RuntimeError", raises(RuntimeError, lambda: model.predict(["x"])))
check("_pipe stays None after unset MODEL_NAME", model._pipe is None and calls == [])
reset(); os.environ["MODEL_NAME"] = ""
check("empty MODEL_NAME raises RuntimeError", raises(RuntimeError, model.load))
check("_pipe stays None after empty MODEL_NAME", model._pipe is None and calls == [])

# type errors
reset(); os.environ["MODEL_NAME"] = "fake/model"
for bad in ["great", ("great",), None, 5, ["great", 1], [None], [b"bytes"]]:
    check(f"predict({bad!r}) raises TypeError", raises(TypeError, lambda b=bad: model.predict(b)))
check("type errors do not load", calls == [] and model._pipe is None)

sys.exit(0 if all(results) else 1)
EOF
)
UNIT_RC=$?
echo "$UNIT_OUT"
[ "$UNIT_RC" = 0 ] && pass "unit checks" || fail "unit checks (rc=$UNIT_RC)"

# ---------- AC: real model ----------
REAL_OUT=$(cd worker && MODEL_NAME="$SST2" "$PY" -c "import model, json; print(json.dumps(model.predict(['great', 'awful'])))" 2>/dev/null | tail -n 1)
echo "real model output: $REAL_OUT"
if echo "$REAL_OUT" | "$PY" -c '
import json, sys
r = json.loads(sys.stdin.read())
ok = (isinstance(r, list) and len(r) == 2
      and r[0]["label"] == "POSITIVE" and r[1]["label"] == "NEGATIVE"
      and all(isinstance(x["score"], float) and 0 < x["score"] <= 1 for x in r))
sys.exit(0 if ok else 1)
' 2>/dev/null; then
  pass "AC: ['great','awful'] -> POSITIVE then NEGATIVE with float scores"
else
  fail "AC: expected POSITIVE then NEGATIVE with scores, got: $REAL_OUT"
fi

# Spec's literal acceptance command prints POSITIVE before NEGATIVE.
LIT=$(cd worker && MODEL_NAME="$SST2" "$PY" -c "import model; print(model.predict(['great', 'awful']))" 2>/dev/null | tail -n 1)
echo "$LIT"
if echo "$LIT" | grep -qE "^\[\{'label': 'POSITIVE', 'score': [0-9.e-]+\}, \{'label': 'NEGATIVE', 'score': [0-9.e-]+\}\]$"; then
  pass "AC: literal acceptance command output"
else
  fail "AC: literal acceptance command output unexpected"
fi

if [ "$FAIL" = 0 ]; then echo "ALL PASSED"; else echo "FAILED"; fi
exit "$FAIL"
