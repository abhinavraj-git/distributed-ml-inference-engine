# f4-1 Tasks: Worker model module

/tasks and /build must not run the model check, and must not write or run pytest. /validate does that.

- [x] 1. Create `worker/requirements.txt` with the CPU extra index URL, `torch>=2.15,<2.16` and `transformers>=5.24,<5.25`. Files: `worker/requirements.txt`
- [x] 2. Confirm the `text-classification` task name and the `pipeline(...)` / `pipe(texts, truncation=True)` call signature against the transformers 5.24 docs or source, without guessing. Files: none (read-only)
- [x] 3. Create `worker/model.py` with the imports (`os`, `transformers.pipeline`) and the module-level `_pipe = None`. No thread settings, no queue code, no DB code, and no loading at import time. Files: `worker/model.py`
- [x] 4. Add `load()` to `worker/model.py`:
  - Return the cached `_pipe` if it is already set.
  - Otherwise read `MODEL_NAME`, raising `RuntimeError` if it is missing or empty.
  - Build `pipeline("text-classification", model=name, device="cpu")`, cache it in `_pipe` and return it.
  Files: `worker/model.py`
- [x] 5. Add `predict(texts)` to `worker/model.py`:
  - Raise `TypeError` if `texts` is not a list of str.
  - Return `[]` for an empty list without loading the model.
  - Otherwise call `load()` and then `pipe(texts, truncation=True)`.
  - Map each result to `{"label": str, "score": float}`, keeping input order.
  Files: `worker/model.py`
- [x] 6. Check the module against the design rules: no `torch.set_num_threads`, no `pika`, no `psycopg`, and no model load at import. Files: `worker/model.py`
