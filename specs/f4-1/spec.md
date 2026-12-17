# f4-1 Worker model module

## Goal

Write `worker/model.py`: load the model once, and `predict(texts)` returns `[{label, score}]`.

## Scope

- Python 3.11.
- `worker/requirements.txt` lists transformers and torch (CPU), compatible with the versions installed in `~/venvs/ie-model` (torch 2.15.x, transformers 5.24.x).
- Use the pipeline API as documented for the installed versions.
- `MODEL_NAME` comes from the environment.
- `load()` loads the model once.
- `predict(texts)` returns one `{"label": str, "score": float}` per text and never reloads the model.

## Out of scope

- Queue code
- Database code
- Torch thread settings

## Files

- `worker/model.py` (create)
- `worker/requirements.txt` (create)

## Acceptance criteria

```sh
source ~/venvs/ie-model/bin/activate
export MODEL_NAME=distilbert/distilbert-base-uncased-finetuned-sst-2-english
(cd worker && python -c "import model; print(model.predict(['great', 'awful']))")
```

- Prints `POSITIVE` first, then `NEGATIVE`, each with a score.
