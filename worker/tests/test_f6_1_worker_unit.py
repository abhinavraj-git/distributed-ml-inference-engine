"""f6-1: unit tests for handle_message idempotency and ack ordering.

Fakes only: no broker, no DB, and never the real model.py.
"""

import json
import logging
import pathlib
import re
import sys
import types
from types import SimpleNamespace

import pytest

if "model" not in sys.modules:
    _fake_model = types.ModuleType("model")
    _fake_model.load = lambda: None
    _fake_model.predict = lambda texts: [{"label": "POSITIVE", "score": 0.9} for _ in texts]
    sys.modules["model"] = _fake_model

import worker  # noqa: E402

JOB_ID = "6f1c2b9e-3d4a-4e8b-9c7d-1a2b3c4d5e6f"
METHOD = SimpleNamespace(delivery_tag=7)
BODY = json.dumps({"jobId": JOB_ID, "text": "great"}).encode()
WORKER_SRC = pathlib.Path(worker.__file__).read_text()


class FakeChannel:
    def __init__(self, calls):
        self.calls = calls

    def __getattr__(self, name):
        def method(*args, **kwargs):
            self.calls.append((name, args, kwargs))

        return method


@pytest.fixture
def calls():
    return []


def install(monkeypatch, calls, claim_result=True, complete_result=True):
    def claim(job_id):
        calls.append(("claim", (job_id,), {}))
        return claim_result

    def complete(job_id, label, score):
        calls.append(("complete", (job_id, label, score), {}))
        return complete_result

    def predict(texts):
        calls.append(("predict", (texts,), {}))
        return [{"label": "NEGATIVE", "score": 0.42} for _ in texts]

    monkeypatch.setattr(worker, "db", SimpleNamespace(claim=claim, complete=complete))
    monkeypatch.setattr(worker, "model", SimpleNamespace(predict=predict, load=lambda: None))


def messages(caplog):
    return [r.getMessage() for r in caplog.records if r.name == "worker"]


def test_claim_false_logs_duplicate_skipped_and_acks(monkeypatch, calls, caplog):
    install(monkeypatch, calls, claim_result=False)
    caplog.set_level(logging.INFO, logger="worker")
    worker.handle_message(FakeChannel(calls), METHOD, None, BODY)
    assert calls == [
        ("claim", (JOB_ID,), {}),
        ("basic_ack", (), {"delivery_tag": 7}),
    ]
    msgs = messages(caplog)
    assert any("duplicate_skipped" in m and JOB_ID in m for m in msgs)
    assert not any("result_written" in m for m in msgs)


def test_complete_true_logs_result_written_then_acks(monkeypatch, calls, caplog):
    install(monkeypatch, calls, complete_result=True)
    caplog.set_level(logging.INFO, logger="worker")
    worker.handle_message(FakeChannel(calls), METHOD, None, BODY)
    assert calls == [
        ("claim", (JOB_ID,), {}),
        ("predict", (["great"],), {}),
        ("complete", (JOB_ID, "NEGATIVE", 0.42), {}),
        ("basic_ack", (), {"delivery_tag": 7}),
    ]
    msgs = messages(caplog)
    assert any("result_written" in m and JOB_ID in m for m in msgs)
    assert not any("duplicate_skipped" in m for m in msgs)


def test_complete_false_logs_duplicate_skipped_and_still_acks(monkeypatch, calls, caplog):
    install(monkeypatch, calls, complete_result=False)
    caplog.set_level(logging.INFO, logger="worker")
    worker.handle_message(FakeChannel(calls), METHOD, None, BODY)
    assert [c[0] for c in calls] == ["claim", "predict", "complete", "basic_ack"]
    assert calls[-1] == ("basic_ack", (), {"delivery_tag": 7})
    msgs = messages(caplog)
    assert any("duplicate_skipped" in m and JOB_ID in m for m in msgs)
    assert not any("result_written" in m for m in msgs)


@pytest.mark.parametrize("claim_result,complete_result", [(True, True), (True, False), (False, True)])
def test_exactly_one_ack_no_nack_on_valid_message(monkeypatch, calls, claim_result, complete_result):
    install(monkeypatch, calls, claim_result=claim_result, complete_result=complete_result)
    worker.handle_message(FakeChannel(calls), METHOD, None, BODY)
    n = [c[0] for c in calls]
    assert n.count("basic_ack") == 1
    assert "basic_nack" not in n
    assert n[-1] == "basic_ack"


def test_malformed_nacks_requeue_false_no_db(monkeypatch, calls):
    install(monkeypatch, calls)
    worker.handle_message(FakeChannel(calls), METHOD, None, b"not json")
    assert calls == [("basic_nack", (), {"delivery_tag": 7, "requeue": False})]


# ------------------------------------------------------------- source audit


def test_no_requeue_true_and_every_nack_requeue_false():
    assert not re.search(r"requeue\s*=\s*True", WORKER_SRC)
    for m in re.finditer(r"basic_nack\(([^)]*)\)", WORKER_SRC):
        assert re.search(r"requeue\s*=\s*False", m.group(1))


def test_no_auto_ack_true():
    assert not re.search(r"auto_ack\s*=\s*True", WORKER_SRC)


def test_comment_explains_ack_last():
    comments = [ln.strip() for ln in WORKER_SRC.splitlines() if ln.strip().startswith("#")]
    assert any(re.search(r"ack", c, re.I) and re.search(r"last|after", c, re.I) for c in comments)
