# f4-2 Review: Worker state transitions in SQL

Reviewed: `git status` / `git diff` changes on `feature/f4-2` (uncommitted; `git diff main...HEAD` is empty) plus untracked `worker/db.py`, `worker/tests/conftest.py`, `worker/tests/test_db_unit.py`, `worker/tests/test_db_integration.py`, `specs/f4-2/*`, against `specs/f4-2/spec.md`, `specs/f4-2/design.md`, `CLAUDE.md`, `SCOPE.md`.

`worker/db.py` matches design.md: `_connect()` raises `RuntimeError("DATABASE_URL is not set")` on missing or empty, one `UPDATE` per transition with `%s` placeholders only, status literals in the SQL text, snake_case columns that match `api/prisma/schema.prisma` `@map`s, `with _connect() as conn:` giving one committed transaction per call, `rowcount == 1` returned from inside the block, no `try`/`except`, no pika or model import, and no connection at import time. `worker/requirements.txt` matches the design exactly. Hard rules: 1 (no schema change) holds. 2 and 4 do not apply. 3 is supported, because each function commits before it returns. Scope: within SCOPE.md.

## MUST-FIX

(none)

## NICE-TO-HAVE

- `worker/tests/test_db_integration.py:20` - With `DATABASE_URL` unset, `assert url` makes all 5 integration tests fail instead of skip, so a plain `pytest worker/tests` fails without a database. This differs from the API Jest suites, which skip when there is no `.env`. It will also matter for the f9-1 CI workflow. Use `pytest.skip(...)` (or a module-level `pytest.mark.skipif`) when `DATABASE_URL` is unset.
- `worker/db.py:13`, `:24` - design.md gives the signatures as `claim(job_id) -> bool` and `complete(job_id, label, score) -> bool`. The code has no return annotations. Add `-> bool` to match the design.
- `specs/f4-2/design.md:9-16` - The Modules table (and `spec.md:25-28` Files) lists only `worker/db.py` and `worker/requirements.txt`, but the branch also adds `worker/tests/conftest.py`, `test_db_unit.py` and `test_db_integration.py`. design.md:86 only says "pytest arrives with the first worker tests in this feature". List the test files in the Modules table so the design matches what ships.
- `worker/requirements.txt` - pytest is now used by the worker but is not declared anywhere (no dev requirements file). Note where it comes from, for example a `worker/requirements-dev.txt`, so f9-1 CI can install it.
- `worker/tests/conftest.py:4` - The `sys.path.insert` hack makes `import db` work. A `pythonpath = .` setting in a pytest config (`worker/pytest.ini` or `pyproject.toml`) does the same thing declaratively. It is fine as is for now.
- `worker/tests/test_db_unit.py:71` - The camelCase regex check `[a-z]+[A-Z][a-zA-Z]*` after removing `"UPDATE"` is fragile, because any future mixed-case SQL fragment would trip it. Line 72 already checks the two real risks (`startedAt`, `completedAt`) explicitly. Consider dropping line 71.
- `worker/tests/test_db_unit.py:141-149` - `importlib.reload(db)` inside a test rebinds the module for every later test. It works today because the other tests use `db.<fn>` attribute access, but it is a hidden coupling. A subprocess import, or checking a `psycopg.connect` spy on a fresh import, would isolate it.
- `specs/f4-2/design.md:7` - The note "psycopg is not installed in `~/venvs/ie-model` yet" is stale now that task 2 installed it. Update or remove it.
- `specs/f4-2/design.md:83` - "/build must not ... write or run pytest" conflicts with :86, which says pytest arrives in this feature. That is consistent only if /validate wrote the tests. State explicitly that /validate owns `worker/tests/`.

## Follow-up (after review)

Fixed:

- `worker/tests/test_db_integration.py` - A module-level `pytestmark = pytest.mark.skipif(...)` now skips all integration tests when `DATABASE_URL` is unset. The `assert url` in the `conn` fixture is gone.
- `worker/db.py` - `claim` and `complete` are annotated `-> bool`, matching design.md.
- `specs/f4-2/design.md` - Removed the stale "psycopg is not installed" note.
- `specs/f4-2/design.md` - Verification now states that /validate owns `worker/tests/` (its test-writer writes the tests and its test-runner runs them), which resolves the conflict between the old lines 83 and 86.

Kept as is:

- Test files not listed in the design.md Modules table or the spec.md Files list.
- pytest not declared in any requirements file (no `worker/requirements-dev.txt`).
- The `sys.path.insert` in `worker/tests/conftest.py`.
- The camelCase regex check in `worker/tests/test_db_unit.py:71`.
- `importlib.reload(db)` in `worker/tests/test_db_unit.py`.
