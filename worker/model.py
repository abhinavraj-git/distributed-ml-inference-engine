"""Sentiment model: load once, predict a list of texts."""

import os

from transformers import pipeline

_pipe = None


def load():
    """Build the text-classification pipeline once and cache it."""
    global _pipe
    if _pipe is not None:
        return _pipe
    name = os.environ.get("MODEL_NAME")
    if not name:
        raise RuntimeError("MODEL_NAME is not set")
    _pipe = pipeline("text-classification", model=name, device="cpu")
    return _pipe


def predict(texts):
    """Return one {"label": str, "score": float} per text, in input order."""
    if not isinstance(texts, list) or not all(isinstance(t, str) for t in texts):
        raise TypeError("texts must be a list of str")
    if not texts:
        return []
    pipe = load()
    results = pipe(texts, truncation=True, batch_size=len(texts))
    return [{"label": str(r["label"]), "score": float(r["score"])} for r in results]
