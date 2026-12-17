# f4-1 Review: Worker model module

Reviewed: `git status` changes on `feature/f4-1` (uncommitted; `git diff main...HEAD` is empty), against `specs/f4-1/spec.md`, `specs/f4-1/design.md`, `CLAUDE.md`, `SCOPE.md`.

`worker/model.py` and `worker/requirements.txt` match design.md exactly: the cached `_pipe`, `load()` raising on unset or empty `MODEL_NAME`, `pipeline("text-classification", model=name, device="cpu")`, the `TypeError` check, `[]` returned without loading, `truncation=True`, and the `{label, score}` mapping. There are no thread settings, no pika or psycopg imports, and nothing loads at import time. CLAUDE.md hard rules 1-4 do not apply here (no schema, queue or DB code). The code stays within SCOPE.md. The installed venv versions (torch 2.15.0, transformers 5.24.1) fit the pins.

## MUST-FIX

(none)

## NICE-TO-HAVE

- `PROGRESS.md:12` - f4-1 is ticked `[x]` before /validate has run. design.md (Verification) says /validate writes the pytest tests in `worker/tests/`, and that folder still has only `.gitkeep`. Tick the box only after validation passes.
- `specs/f4-1/design.md:7` - The note saying `~/venvs/ie-model` is missing is stale. The venv exists with torch 2.15.0 and transformers 5.24.1. Remove the note or update it.
- `specs/f4-1/design.md:83` - "After approval, write this design to `specs/f4-1/design.md`" is a leftover planning instruction inside the design file itself. Remove it.
- `scripts/verify/f4-1.sh:131` and `:147` - The real model loads twice, in two separate Python processes, for the same input. That is duplicated work and doubles the slowest step. Run the command once, then check both the JSON shape and the literal `print` format from that one run, or drop the JSON variant.
- `scripts/verify/f4-1.sh:131`, `:147` - `2>/dev/null` throws away stderr from the real-model runs. If the model fails to download or load, the script only prints an empty `got:` with no traceback. Capture stderr and show it when the check fails.
- `scripts/verify/f4-1.sh:9-16`, `:7` - The CLAUDE.md shell helpers (`q`, `post`, `hcode`, `jid`, `API`, ...) and `REPO` are defined but never used. This follows the sibling scripts' template, but it is dead code in this script.
- `scripts/verify/f4-1.sh:41-124` - The in-line fake-pipeline unit checks repeat what design.md assigns to the pytest suite in `worker/tests/`. Once those tests exist, have the script run `pytest worker/tests` instead, so the same tests are not kept in two places.
- `worker/model.py:29` - `results` relies on the pipeline returning a flat list of dicts for list input. That holds for text-classification with the default `top_k`. A short comment saying so would make the assumption visible for f10-1 batching changes.
- `worker/__pycache__/` - Created by the verify run. It is ignored by `.gitignore`, so no action is needed. Just confirm it stays out of any commit.

## Follow-up (after review)

- MUST-FIX: none.
- Fixed: design.md updated (stale venv note replaced, leftover planning line removed, Verification now describes the verify script instead of pytest tests).
- Kept as is: PROGRESS.md ticked at /build (intended); the verify script loads the real model twice, hides stderr, has unused helpers and repeats unit checks; no comment on the pipeline result shape; worker/__pycache__ is git-ignored.
- Final: scripts/verify/f4-1.sh 37 of 37 checks passed; acceptance printed POSITIVE (0.99986...) then NEGATIVE (0.99979...); api suite 7 of 7 suites, 42 passed, 18 skipped (no .env); worker pytest not run (no tests yet, starts in f4-2).
