# f4-1 Design: Worker model module

## Context

The worker needs a model module that has no queue or database code. It loads the sentiment model once and labels a list of texts. `predict` takes a list now because f10-1's dynamic batching will pass in several texts at once. f4-3 (the consume loop) will import this module. This step only writes `specs/f4-1/design.md`. No code is written.

Note: `~/venvs/ie-model` was rebuilt on 2026-12-17 with Python 3.11.18, torch 2.15.0 and transformers 5.24.1.

## Modules

| Module | Change |
|---|---|
| `worker/model.py` | **Create.** Module-level cached pipeline, plus `load()` and `predict(texts)`. |
| `worker/requirements.txt` | **Create.** Lists `torch` (CPU) and `transformers`. |

There is no existing worker code to reuse (`worker/` holds only an empty `tests/`).

## `worker/requirements.txt`

```
--extra-index-url https://download.pytorch.org/whl/cpu
torch>=2.15,<2.16
transformers>=5.24,<5.25
```

The CPU index keeps Linux and Docker installs (f5-1) CPU-only. On macOS, pip still picks the normal wheel. No other packages are listed: pika and psycopg belong to later features.

## Functions (in `worker/model.py`)

- **`_pipe = None`**: the module-level cache, which holds the only pipeline instance.
- **`load()`**:
  - If `_pipe` is already set, it returns it straight away.
  - Otherwise it reads `os.environ.get("MODEL_NAME")` and raises `RuntimeError("MODEL_NAME is not set")` if the value is missing or empty.
  - It then builds `transformers.pipeline("text-classification", model=name, device="cpu")`, stores the result in `_pipe` and returns it.
  - `"text-classification"` is the canonical task name; `"sentiment-analysis"` is only an alias. /build confirms both the task name and the call signature against the installed transformers 5.24 docs and source, and does not guess.
- **`predict(texts)`**:
  - If `texts` is not a `list` of `str`, it raises `TypeError`.
  - An empty list returns `[]` without loading the model.
  - Otherwise it calls `pipe = load()` and then `pipe(texts, truncation=True)`.
  - It maps each result to `{"label": str(r["label"]), "score": float(r["score"])}` and returns the list in input order, one entry per text.

Rules: no `torch.set_num_threads` or other thread settings (those come in f10-1), no `import pika`, no `import psycopg`, and no model loading at import time.

## Order of operations

1. `import model` loads `transformers` but not the model, so the import is cheap and has no side effects.
2. The first `predict([...])` call, or an explicit `load()`, reads `MODEL_NAME`, builds the pipeline once and caches it in `_pipe`.
3. Later `predict` calls reuse `_pipe` and never reload the model.
4. The pipeline runs one batched call over the list, and the results come back in input order.

## Error handling

| Case | Result |
|---|---|
| `MODEL_NAME` unset or empty | `RuntimeError` from `load()`. `_pipe` stays `None`. |
| Model download or load fails | The transformers exception propagates. `_pipe` stays `None`, so a later call can retry. |
| `texts` is not a list of str | `TypeError`. |
| `texts == []` | Returns `[]`. |
| Text longer than the model's maximum length | `truncation=True` cuts it to 512 tokens, so there is no crash. |

The module never catches errors: the consume loop (f4-3 and f6-2) decides whether to retry or dead-letter.

## How each acceptance criterion is met

**`(cd worker && python -c "import model; print(model.predict(['great', 'awful']))")` prints POSITIVE then NEGATIVE, each with a score:**

- `predict` loads the model lazily from `MODEL_NAME` (the distilbert SST-2 model).
- It runs both texts in one call, keeps them in input order and maps each result to `{"label", "score"}`.
- The output is `[{'label': 'POSITIVE', 'score': 0.99…}, {'label': 'NEGATIVE', 'score': 0.99…}]`.

## Verification

**Run by /validate only. /tasks and /build must not run the model check, and must not write or run pytest.**

- Activate `~/venvs/ie-model`, export `MODEL_NAME`, and run the spec's acceptance command.
- /validate's test-writer wrote `scripts/verify/f4-1.sh` instead of pytest tests, because its agent rules say worker pytest tests must not import `model.py`. The script holds the fake-pipeline checks (one pipeline build for two predict calls, output shape and order, `predict([])`, missing MODEL_NAME, non-list TypeError) and the real-model acceptance command. pytest is not installed yet; it arrives with the first worker tests in f4-2.
