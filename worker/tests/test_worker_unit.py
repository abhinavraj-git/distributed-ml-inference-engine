"""Unit tests for worker.py using fakes only (no broker, no DB, no real model)."""

import importlib
import json
import logging
import sys
import types
from types import SimpleNamespace

import pika
import pytest

# Never import the real model.py (it imports transformers at import time).
# Install a stub before worker.py is imported.
_fake_model = types.ModuleType("model")
_fake_model.load = lambda: None
_fake_model.predict = lambda texts: [{"label": "POSITIVE", "score": 0.9} for _ in texts]
sys.modules["model"] = _fake_model

import worker  # noqa: E402

SECRET_URL = "amqp://sekretuser:sekretpass@rabbit-host:5672/%2F"


class Recorder:
    """Records calls across fakes into one ordered list."""

    def __init__(self):
        self.calls = []


class FakeChannel:
    def __init__(self, rec):
        self.rec = rec

    def __getattr__(self, name):
        def method(*args, **kwargs):
            self.rec.calls.append((name, args, kwargs))

        return method


def make_db(rec, claim_result=True, claim_exc=None, complete_exc=None):
    def claim(job_id):
        rec.calls.append(("claim", (job_id,), {}))
        if claim_exc:
            raise claim_exc
        return claim_result

    def complete(job_id, label, score):
        rec.calls.append(("complete", (job_id, label, score), {}))
        if complete_exc:
            raise complete_exc
        return True

    return SimpleNamespace(claim=claim, complete=complete)


def make_model(rec, predict_exc=None):
    def predict(texts):
        rec.calls.append(("predict", (texts,), {}))
        if predict_exc:
            raise predict_exc
        return [{"label": "POSITIVE", "score": 0.99} for _ in texts]

    def load():
        rec.calls.append(("load", (), {}))

    return SimpleNamespace(predict=predict, load=load)


@pytest.fixture
def rec(monkeypatch):
    r = Recorder()
    monkeypatch.setattr(worker, "db", make_db(r))
    monkeypatch.setattr(worker, "model", make_model(r))
    return r


def names(rec):
    return [c[0] for c in rec.calls]


METHOD = SimpleNamespace(delivery_tag=42)


# ---------------------------------------------------------------- import


def test_import_has_no_side_effects(monkeypatch):
    def boom(*a, **k):
        raise AssertionError("BlockingConnection called at import")

    loads = []
    monkeypatch.setattr(pika, "BlockingConnection", boom)
    monkeypatch.setattr(_fake_model, "load", lambda: loads.append(1))
    monkeypatch.setenv("RABBITMQ_URL", SECRET_URL)
    root_handlers = list(logging.getLogger().handlers)
    importlib.reload(worker)
    assert loads == []
    # logging.basicConfig was not called at import.
    assert logging.getLogger().handlers == root_handlers


def test_constants():
    assert worker.JOBS_QUEUE == "inference.jobs"
    assert worker.DLX == "jobs.dlx"
    assert worker.DLQ == "inference.jobs.dlq"


# ---------------------------------------------------------------- connect


def test_backoff_delays_then_raises(monkeypatch, caplog):
    attempts = []

    def fail(params):
        attempts.append(params)
        raise pika.exceptions.AMQPConnectionError(f"cannot reach {SECRET_URL}")

    monkeypatch.setattr(pika, "BlockingConnection", fail)
    sleeps = []
    caplog.set_level(logging.DEBUG)
    with pytest.raises(RuntimeError):
        worker.connect_with_retry(SECRET_URL, sleep=sleeps.append)

    assert len(attempts) == 10
    assert [round(s * 1000) for s in sleeps] == [
        250, 500, 1000, 2000, 4000, 5000, 5000, 5000, 5000,
    ]
    for r in caplog.records:
        text = r.getMessage()
        assert SECRET_URL not in text
        assert "sekretpass" not in text
        assert "sekretuser" not in text


def test_runtime_error_message_has_no_url(monkeypatch):
    def fail(params):
        raise pika.exceptions.AMQPConnectionError(SECRET_URL)

    monkeypatch.setattr(pika, "BlockingConnection", fail)
    with pytest.raises(RuntimeError) as ei:
        worker.connect_with_retry(SECRET_URL, sleep=lambda s: None)
    assert "sekretpass" not in str(ei.value)


def test_success_on_later_attempt_returns_connection(monkeypatch, caplog):
    sentinel = object()
    count = {"n": 0}

    def flaky(params):
        count["n"] += 1
        if count["n"] < 4:
            raise pika.exceptions.AMQPConnectionError(SECRET_URL)
        return sentinel

    monkeypatch.setattr(pika, "BlockingConnection", flaky)
    sleeps = []
    caplog.set_level(logging.DEBUG)
    conn = worker.connect_with_retry(SECRET_URL, sleep=sleeps.append)
    assert conn is sentinel
    assert count["n"] == 4
    assert [round(s * 1000) for s in sleeps] == [250, 500, 1000]
    assert all("sekretpass" not in r.getMessage() for r in caplog.records)


def test_success_first_attempt_no_sleep(monkeypatch):
    sentinel = object()
    monkeypatch.setattr(pika, "BlockingConnection", lambda p: sentinel)
    sleeps = []
    assert worker.connect_with_retry(SECRET_URL, sleep=sleeps.append) is sentinel
    assert sleeps == []


# ---------------------------------------------------------------- topology


def test_declare_topology_exact_calls():
    r = Recorder()
    worker.declare_topology(FakeChannel(r))
    assert r.calls == [
        ("exchange_declare", (), {"exchange": "jobs.dlx", "exchange_type": "fanout", "durable": True}),
        ("queue_declare", (), {"queue": "inference.jobs.dlq", "durable": True}),
        ("queue_bind", (), {"queue": "inference.jobs.dlq", "exchange": "jobs.dlx", "routing_key": ""}),
        (
            "queue_declare",
            (),
            {
                "queue": "inference.jobs",
                "durable": True,
                "arguments": {"x-dead-letter-exchange": "jobs.dlx"},
            },
        ),
    ]
    for _, _, kw in r.calls:
        assert "x-queue-type" not in (kw.get("arguments") or {})


# ---------------------------------------------------------------- handle_message


JOB_ID = "6f1c2b9e-3d4a-4e8b-9c7d-1a2b3c4d5e6f"
MISSING_ID = "00000000-0000-4000-8000-000000000000"


def test_happy_path_order(rec):
    body = json.dumps({"jobId": JOB_ID, "text": "great"}).encode()
    worker.handle_message(FakeChannel(rec), METHOD, None, body)
    assert rec.calls == [
        ("claim", (JOB_ID,), {}),
        ("predict", (["great"],), {}),
        ("complete", (JOB_ID, "POSITIVE", 0.99), {}),
        ("basic_ack", (), {"delivery_tag": 42}),
    ]


@pytest.mark.parametrize(
    "body",
    [
        b"not json",
        b"",
        b"{",
        json.dumps({"text": "x"}).encode(),
        json.dumps({"jobId": "j"}).encode(),
        json.dumps({"jobId": 1, "text": "x"}).encode(),
        json.dumps({"jobId": "j", "text": 5}).encode(),
        json.dumps({"jobId": None, "text": "x"}).encode(),
        json.dumps(["jobId", "text"]).encode(),
        json.dumps("string").encode(),
        json.dumps({"jobId": "not-a-uuid", "text": "x"}).encode(),
        json.dumps({"jobId": "", "text": "x"}).encode(),
    ],
)
def test_malformed_body_nacks_without_requeue(rec, body):
    worker.handle_message(FakeChannel(rec), METHOD, None, body)
    assert rec.calls == [("basic_nack", (), {"delivery_tag": 42, "requeue": False})]


def test_claim_false_acks_no_predict(rec, monkeypatch):
    monkeypatch.setattr(worker, "db", make_db(rec, claim_result=False))
    body = json.dumps({"jobId": MISSING_ID, "text": "x"}).encode()
    worker.handle_message(FakeChannel(rec), METHOD, None, body)
    assert rec.calls == [
        ("claim", (MISSING_ID,), {}),
        ("basic_ack", (), {"delivery_tag": 42}),
    ]


# Only claim errors propagate; predict/complete errors go through handle_failure (f6-2 tests).
@pytest.mark.parametrize("where", ["claim"])
def test_exceptions_propagate_without_ack_or_nack(rec, monkeypatch, where):
    exc = RuntimeError(f"{where} failed")
    if where == "claim":
        monkeypatch.setattr(worker, "db", make_db(rec, claim_exc=exc))
    elif where == "complete":
        monkeypatch.setattr(worker, "db", make_db(rec, complete_exc=exc))
    else:
        monkeypatch.setattr(worker, "model", make_model(rec, predict_exc=exc))
    body = json.dumps({"jobId": JOB_ID, "text": "x"}).encode()
    with pytest.raises(RuntimeError):
        worker.handle_message(FakeChannel(rec), METHOD, None, body)
    n = names(rec)
    assert "basic_ack" not in n
    assert "basic_nack" not in n
    assert n[-1] == where


# ---------------------------------------------------------------- main


def test_main_requires_rabbitmq_url(rec, monkeypatch):
    monkeypatch.delenv("RABBITMQ_URL", raising=False)

    def boom(*a, **k):
        raise AssertionError("should not connect")

    monkeypatch.setattr(pika, "BlockingConnection", boom)
    with pytest.raises(RuntimeError):
        worker.main()
    assert "load" not in names(rec)


def test_main_empty_rabbitmq_url(rec, monkeypatch):
    monkeypatch.setenv("RABBITMQ_URL", "")

    def boom(*a, **k):
        raise AssertionError("should not connect")

    monkeypatch.setattr(pika, "BlockingConnection", boom)
    with pytest.raises(RuntimeError):
        worker.main()
    assert names(rec) == []


class LoopChannel(FakeChannel):
    """Records every call; consume() idles once and sets the stop flag, ending main's loop."""

    def consume(self, queue, auto_ack=False, inactivity_timeout=None):
        self.rec.calls.append(
            ("consume", (queue,), {"auto_ack": auto_ack, "inactivity_timeout": inactivity_timeout})
        )
        worker._stopping = True
        return iter([(None, None, None)])


def _fake_torch(rec):
    return SimpleNamespace(
        set_num_threads=lambda n: rec.calls.append(("set_num_threads", (n,), {})),
        get_num_threads=lambda: 1,
    )


@pytest.mark.parametrize("batch_env,prefetch", [(None, 16), ("16", 16), ("1", 1), ("7", 7)])
def test_main_loads_model_before_connect_and_consumes(rec, monkeypatch, batch_env, prefetch):
    monkeypatch.setenv("RABBITMQ_URL", SECRET_URL)
    if batch_env is None:
        monkeypatch.delenv("MAX_BATCH_SIZE", raising=False)
    else:
        monkeypatch.setenv("MAX_BATCH_SIZE", batch_env)
    monkeypatch.delenv("TORCH_THREADS", raising=False)
    monkeypatch.delenv("MAX_BATCH_WAIT_MS", raising=False)
    monkeypatch.setattr(worker, "_stopping", False)
    monkeypatch.setattr(worker, "torch", _fake_torch(rec))
    monkeypatch.setattr(worker.signal, "signal", lambda s, h: None)
    ch = LoopChannel(rec)

    class FakeConn:
        def __init__(self, params):
            rec.calls.append(("connect", (), {}))

        def channel(self):
            return ch

        def close(self):
            rec.calls.append(("close", (), {}))

    monkeypatch.setattr(pika, "BlockingConnection", FakeConn)
    worker.main()

    n = names(rec)
    assert n.index("set_num_threads") < n.index("load") < n.index("connect")
    assert ("set_num_threads", (1,), {}) in rec.calls
    assert n.count("load") == 1
    assert n[n.index("connect") + 1 : n.index("connect") + 5] == [
        "exchange_declare",
        "queue_declare",
        "queue_bind",
        "queue_declare",
    ]

    qos = [c for c in rec.calls if c[0] == "basic_qos"]
    assert qos == [("basic_qos", (), {"prefetch_count": prefetch})]

    consume = [c for c in rec.calls if c[0] == "consume"]
    assert len(consume) == 1
    assert consume[0][1] == ("inference.jobs",)
    assert consume[0][2]["auto_ack"] is False

    assert "basic_consume" not in n
    assert "start_consuming" not in n
    assert n.index("basic_qos") < n.index("consume") < n.index("close")
    assert n[-1] == "close"


def test_main_propagates_load_failure_without_connecting(rec, monkeypatch):
    monkeypatch.setenv("RABBITMQ_URL", SECRET_URL)

    def bad_load():
        raise RuntimeError("MODEL_NAME is not set")

    monkeypatch.setattr(worker.model, "load", bad_load)

    def boom(*a, **k):
        raise AssertionError("should not connect")

    monkeypatch.setattr(pika, "BlockingConnection", boom)
    with pytest.raises(RuntimeError, match="MODEL_NAME"):
        worker.main()
