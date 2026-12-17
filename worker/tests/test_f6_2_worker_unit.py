"""f6-2: unit tests for the failure hook, retry decision, republish and dead-letter path.

Fakes only: no broker, no DB, and never the real model.py.
"""

import importlib
import json
import logging
import pathlib
import re
import sys
import types
from types import SimpleNamespace

import pika
import pytest

if "model" not in sys.modules:
    _fake_model = types.ModuleType("model")
    _fake_model.load = lambda: None
    _fake_model.predict = lambda texts: [{"label": "POSITIVE", "score": 0.9} for _ in texts]
    sys.modules["model"] = _fake_model

import worker  # noqa: E402

JOB_ID = "6f1c2b9e-3d4a-4e8b-9c7d-1a2b3c4d5e6f"
TAG = 11
METHOD = SimpleNamespace(delivery_tag=TAG)
WORKER_SRC = pathlib.Path(worker.__file__).read_text()


def body_for(text):
    return json.dumps({"jobId": JOB_ID, "text": text}).encode()


def props(attempt=None, headers="unset"):
    if headers != "unset":
        return pika.BasicProperties(headers=headers)
    if attempt is None:
        return pika.BasicProperties()
    return pika.BasicProperties(headers={"x-attempt": attempt})


class FakeChannel:
    def __init__(self, calls, fail_on=None):
        self.calls = calls
        self.fail_on = fail_on or {}

    def __getattr__(self, name):
        def method(*args, **kwargs):
            self.calls.append((name, args, kwargs))
            if name in self.fail_on:
                raise self.fail_on[name]

        return method


@pytest.fixture
def calls():
    return []


def install(
    monkeypatch,
    calls,
    claim_result=True,
    predict_exc=None,
    complete_exc=None,
    mark_failed_exc=None,
):
    def claim(job_id):
        calls.append(("claim", (job_id,), {}))
        return claim_result

    def complete(job_id, label, score):
        calls.append(("complete", (job_id, label, score), {}))
        if complete_exc:
            raise complete_exc
        return True

    def mark_failed(job_id, error):
        calls.append(("mark_failed", (job_id, error), {}))
        if mark_failed_exc:
            raise mark_failed_exc
        return True

    def predict(texts):
        calls.append(("predict", (texts,), {}))
        if predict_exc:
            raise predict_exc
        return [{"label": "POSITIVE", "score": 0.8} for _ in texts]

    monkeypatch.setattr(
        worker, "db", SimpleNamespace(claim=claim, complete=complete, mark_failed=mark_failed)
    )
    monkeypatch.setattr(worker, "model", SimpleNamespace(predict=predict, load=lambda: None))


def names(calls):
    return [c[0] for c in calls]


# ---------------------------------------------------------------- constants


def test_connect_constant_renamed_and_still_ten():
    assert worker.CONNECT_MAX_ATTEMPTS == 10


def test_max_attempts_default_is_three(monkeypatch):
    monkeypatch.delenv("MAX_ATTEMPTS", raising=False)
    try:
        importlib.reload(worker)
        assert worker.MAX_ATTEMPTS == 3
        assert isinstance(worker.MAX_ATTEMPTS, int)
    finally:
        importlib.reload(worker)


def test_max_attempts_from_env(monkeypatch):
    monkeypatch.setenv("MAX_ATTEMPTS", "5")
    try:
        importlib.reload(worker)
        assert worker.MAX_ATTEMPTS == 5
        assert worker.CONNECT_MAX_ATTEMPTS == 10
    finally:
        monkeypatch.delenv("MAX_ATTEMPTS", raising=False)
        importlib.reload(worker)


def test_connect_retry_uses_connect_constant_not_job_max(monkeypatch):
    monkeypatch.setattr(worker, "MAX_ATTEMPTS", 2)
    attempts = []

    def fail(params):
        attempts.append(1)
        raise pika.exceptions.AMQPConnectionError("x")

    monkeypatch.setattr(pika, "BlockingConnection", fail)
    with pytest.raises(RuntimeError):
        worker.connect_with_retry("amqp://h/", sleep=lambda s: None)
    assert len(attempts) == 10


# ---------------------------------------------------------------- maybe_fail


def test_maybe_fail_raises_with_hook_on(monkeypatch):
    monkeypatch.setenv("TEST_HOOKS", "1")
    with pytest.raises(RuntimeError, match="injected failure"):
        worker.maybe_fail("__FAIL__")


@pytest.mark.parametrize("value", [None, "0", "", "true", "yes", " 1", "1 ", "2"])
def test_maybe_fail_noop_unless_hook_exactly_one(monkeypatch, value):
    if value is None:
        monkeypatch.delenv("TEST_HOOKS", raising=False)
    else:
        monkeypatch.setenv("TEST_HOOKS", value)
    assert worker.maybe_fail("__FAIL__") is None


@pytest.mark.parametrize("text", ["great", "__fail__", "__FAIL__ ", " __FAIL__", "x__FAIL__", ""])
def test_maybe_fail_noop_for_other_text(monkeypatch, text):
    monkeypatch.setenv("TEST_HOOKS", "1")
    assert worker.maybe_fail(text) is None


def test_maybe_fail_reads_env_at_call_time(monkeypatch):
    monkeypatch.delenv("TEST_HOOKS", raising=False)
    assert worker.maybe_fail("__FAIL__") is None
    monkeypatch.setenv("TEST_HOOKS", "1")
    with pytest.raises(RuntimeError):
        worker.maybe_fail("__FAIL__")
    monkeypatch.setenv("TEST_HOOKS", "0")
    assert worker.maybe_fail("__FAIL__") is None


# ---------------------------------------------------------------- get_attempt


@pytest.mark.parametrize("value,expected", [(1, 1), (2, 2), (3, 3), ("2", 2), (7, 7)])
def test_get_attempt_valid(value, expected):
    assert worker.get_attempt(props(value)) == expected


@pytest.mark.parametrize(
    "p",
    [
        None,
        pika.BasicProperties(),
        pika.BasicProperties(headers=None),
        pika.BasicProperties(headers={}),
        pika.BasicProperties(headers={"other": 5}),
        pika.BasicProperties(headers={"x-attempt": None}),
        pika.BasicProperties(headers={"x-attempt": "abc"}),
        pika.BasicProperties(headers={"x-attempt": ""}),
        pika.BasicProperties(headers={"x-attempt": [1]}),
        SimpleNamespace(),
    ],
)
def test_get_attempt_defaults_to_one(p):
    assert worker.get_attempt(p) == 1


# ---------------------------------------------------------------- decide


@pytest.mark.parametrize(
    "attempt,max_attempts,expected",
    [
        (1, 3, "retry"),
        (2, 3, "retry"),
        (3, 3, "dead_letter"),
        (4, 3, "dead_letter"),
        (1, 1, "dead_letter"),
        (0, 3, "retry"),
    ],
)
def test_decide(attempt, max_attempts, expected):
    assert worker.decide(attempt, max_attempts) == expected


# ---------------------------------------------------------------- republish


def test_republish_exact_call(calls):
    body = body_for("__FAIL__")
    worker.republish(FakeChannel(calls), body, 1)
    assert len(calls) == 1
    name, args, kw = calls[0]
    assert name == "basic_publish"
    assert args == ()
    assert kw["exchange"] == ""
    assert kw["routing_key"] == "inference.jobs"
    assert kw["body"] is body
    p = kw["properties"]
    assert p.delivery_mode == 2
    assert p.content_type == "application/json"
    assert p.headers == {"x-attempt": 2}


@pytest.mark.parametrize("attempt", [1, 2, 5])
def test_republish_increments_attempt(calls, attempt):
    worker.republish(FakeChannel(calls), b"x", attempt)
    assert calls[0][2]["properties"].headers == {"x-attempt": attempt + 1}


# ---------------------------------------------------------------- handle_failure


def assert_no_dlx_publish_and_no_requeue_true(calls):
    for name, args, kw in calls:
        if name == "basic_publish":
            assert kw.get("exchange") not in (worker.DLX,)
            assert kw.get("routing_key") != worker.DLQ
        if name in ("basic_nack", "basic_reject"):
            assert kw.get("requeue") is False


@pytest.mark.parametrize("attempt", [1, 2])
def test_handle_failure_retry_publishes_then_acks(monkeypatch, calls, attempt, caplog):
    install(monkeypatch, calls)
    monkeypatch.setattr(worker, "MAX_ATTEMPTS", 3)
    caplog.set_level(logging.INFO, logger="worker")
    body = body_for("__FAIL__")
    worker.handle_failure(
        FakeChannel(calls), METHOD, props(attempt), body, JOB_ID, RuntimeError("boom")
    )
    assert names(calls) == ["basic_publish", "basic_ack"]
    kw = calls[0][2]
    assert kw["exchange"] == ""
    assert kw["routing_key"] == "inference.jobs"
    assert kw["body"] is body
    assert kw["properties"].delivery_mode == 2
    assert kw["properties"].headers == {"x-attempt": attempt + 1}
    assert calls[1] == ("basic_ack", (), {"delivery_tag": TAG})
    assert_no_dlx_publish_and_no_requeue_true(calls)
    msgs = [r.getMessage() for r in caplog.records if r.name == "worker"]
    assert sum(JOB_ID in m for m in msgs) == 1


def test_handle_failure_missing_header_treated_as_attempt_one(monkeypatch, calls):
    install(monkeypatch, calls)
    monkeypatch.setattr(worker, "MAX_ATTEMPTS", 3)
    worker.handle_failure(FakeChannel(calls), METHOD, None, b"b", JOB_ID, RuntimeError("x"))
    assert names(calls) == ["basic_publish", "basic_ack"]
    assert calls[0][2]["properties"].headers == {"x-attempt": 2}


@pytest.mark.parametrize("attempt", [3, 4])
def test_handle_failure_dead_letter_marks_then_nacks(monkeypatch, calls, attempt, caplog):
    install(monkeypatch, calls)
    monkeypatch.setattr(worker, "MAX_ATTEMPTS", 3)
    caplog.set_level(logging.INFO, logger="worker")
    worker.handle_failure(
        FakeChannel(calls),
        METHOD,
        props(attempt),
        body_for("__FAIL__"),
        JOB_ID,
        RuntimeError("injected failure"),
    )
    assert calls == [
        ("mark_failed", (JOB_ID, "RuntimeError: injected failure"), {}),
        ("basic_nack", (), {"delivery_tag": TAG, "requeue": False}),
    ]
    assert "basic_publish" not in names(calls)
    assert "basic_ack" not in names(calls)
    msgs = [r.getMessage() for r in caplog.records if r.name == "worker"]
    assert sum(JOB_ID in m for m in msgs) == 1


def test_handle_failure_respects_env_max_attempts(monkeypatch, calls):
    install(monkeypatch, calls)
    monkeypatch.setattr(worker, "MAX_ATTEMPTS", 5)
    worker.handle_failure(FakeChannel(calls), METHOD, props(4), b"b", JOB_ID, ValueError("v"))
    assert names(calls) == ["basic_publish", "basic_ack"]
    calls.clear()
    worker.handle_failure(FakeChannel(calls), METHOD, props(5), b"b", JOB_ID, ValueError("v"))
    assert names(calls) == ["mark_failed", "basic_nack"]
    assert calls[0][1] == (JOB_ID, "ValueError: v")


def test_handle_failure_republish_error_propagates_without_ack(monkeypatch, calls):
    install(monkeypatch, calls)
    monkeypatch.setattr(worker, "MAX_ATTEMPTS", 3)
    ch = FakeChannel(calls, fail_on={"basic_publish": ConnectionError("down")})
    with pytest.raises(ConnectionError):
        worker.handle_failure(ch, METHOD, props(1), b"b", JOB_ID, RuntimeError("x"))
    assert names(calls) == ["basic_publish"]


def test_handle_failure_mark_failed_error_propagates_without_nack(monkeypatch, calls):
    install(monkeypatch, calls, mark_failed_exc=ConnectionError("db down"))
    monkeypatch.setattr(worker, "MAX_ATTEMPTS", 3)
    with pytest.raises(ConnectionError):
        worker.handle_failure(
            FakeChannel(calls), METHOD, props(3), b"b", JOB_ID, RuntimeError("x")
        )
    assert names(calls) == ["mark_failed"]


# ---------------------------------------------------------------- handle_message


def test_handle_message_hook_on_fail_text_retries(monkeypatch, calls):
    install(monkeypatch, calls)
    monkeypatch.setattr(worker, "MAX_ATTEMPTS", 3)
    monkeypatch.setenv("TEST_HOOKS", "1")
    body = body_for("__FAIL__")
    worker.handle_message(FakeChannel(calls), METHOD, props(1), body)
    # maybe_fail runs before predict, so predict and complete are never reached.
    assert names(calls) == ["claim", "basic_publish", "basic_ack"]
    assert calls[1][2]["body"] is body
    assert calls[1][2]["properties"].headers == {"x-attempt": 2}


def test_handle_message_hook_on_fail_text_dead_letters_at_max(monkeypatch, calls):
    install(monkeypatch, calls)
    monkeypatch.setattr(worker, "MAX_ATTEMPTS", 3)
    monkeypatch.setenv("TEST_HOOKS", "1")
    worker.handle_message(FakeChannel(calls), METHOD, props(3), body_for("__FAIL__"))
    assert calls == [
        ("claim", (JOB_ID,), {}),
        ("mark_failed", (JOB_ID, "RuntimeError: injected failure"), {}),
        ("basic_nack", (), {"delivery_tag": TAG, "requeue": False}),
    ]


def test_handle_message_hook_off_fail_text_processes_normally(monkeypatch, calls):
    install(monkeypatch, calls)
    monkeypatch.delenv("TEST_HOOKS", raising=False)
    worker.handle_message(FakeChannel(calls), METHOD, props(1), body_for("__FAIL__"))
    assert names(calls) == ["claim", "predict", "complete", "basic_ack"]


def test_handle_message_maybe_fail_called_once_before_predict(monkeypatch, calls):
    install(monkeypatch, calls)
    seen = []

    def spy(text):
        seen.append(text)
        calls.append(("maybe_fail", (text,), {}))

    monkeypatch.setattr(worker, "maybe_fail", spy)
    worker.handle_message(FakeChannel(calls), METHOD, props(1), body_for("great"))
    assert seen == ["great"]
    assert names(calls) == ["claim", "maybe_fail", "predict", "complete", "basic_ack"]


def test_handle_message_maybe_fail_not_called_on_duplicate_claim(monkeypatch, calls):
    install(monkeypatch, calls, claim_result=False)
    seen = []
    monkeypatch.setattr(worker, "maybe_fail", seen.append)
    worker.handle_message(FakeChannel(calls), METHOD, props(1), body_for("__FAIL__"))
    assert seen == []
    assert names(calls) == ["claim", "basic_ack"]


@pytest.mark.parametrize("where", ["predict", "complete"])
@pytest.mark.parametrize("attempt,expected", [(1, "retry"), (3, "dead_letter")])
def test_predict_or_complete_exception_goes_through_handle_failure(
    monkeypatch, calls, where, attempt, expected
):
    exc = ValueError(f"{where} broke")
    if where == "predict":
        install(monkeypatch, calls, predict_exc=exc)
    else:
        install(monkeypatch, calls, complete_exc=exc)
    monkeypatch.setattr(worker, "MAX_ATTEMPTS", 3)
    seen = []
    real = worker.handle_failure

    def spy(ch, method, properties, body, job_id, err):
        seen.append((job_id, err))
        return real(ch, method, properties, body, job_id, err)

    monkeypatch.setattr(worker, "handle_failure", spy)
    body = body_for("great")
    worker.handle_message(FakeChannel(calls), METHOD, props(attempt), body)
    assert seen == [(JOB_ID, exc)]
    n = names(calls)
    if expected == "retry":
        assert n[-2:] == ["basic_publish", "basic_ack"]
        assert n.count("basic_ack") == 1
        assert calls[-2][2]["body"] is body
    else:
        assert calls[-2:] == [
            ("mark_failed", (JOB_ID, f"ValueError: {where} broke"), {}),
            ("basic_nack", (), {"delivery_tag": TAG, "requeue": False}),
        ]
        assert "basic_ack" not in n
    assert_no_dlx_publish_and_no_requeue_true(calls)


def test_failing_final_ack_propagates_without_republish(monkeypatch, calls):
    install(monkeypatch, calls)
    handled = []
    republished = []
    monkeypatch.setattr(worker, "handle_failure", lambda *a, **k: handled.append(a))
    monkeypatch.setattr(worker, "republish", lambda *a, **k: republished.append(a))
    ch = FakeChannel(calls, fail_on={"basic_ack": ConnectionError("channel closed")})
    with pytest.raises(ConnectionError, match="channel closed"):
        worker.handle_message(ch, METHOD, props(1), body_for("great"))
    assert handled == []
    assert republished == []
    n = names(calls)
    assert n == ["claim", "predict", "complete", "basic_ack"]
    assert "basic_publish" not in n
    assert "basic_nack" not in n


def test_claim_exception_still_propagates_unhandled(monkeypatch, calls):
    install(monkeypatch, calls)

    def bad_claim(job_id):
        calls.append(("claim", (job_id,), {}))
        raise RuntimeError("db down")

    monkeypatch.setattr(worker.db, "claim", bad_claim)
    handled = []
    monkeypatch.setattr(worker, "handle_failure", lambda *a, **k: handled.append(a))
    with pytest.raises(RuntimeError, match="db down"):
        worker.handle_message(FakeChannel(calls), METHOD, props(1), body_for("great"))
    assert handled == []
    assert names(calls) == ["claim"]


def test_malformed_path_unchanged(monkeypatch, calls):
    install(monkeypatch, calls)
    monkeypatch.setenv("TEST_HOOKS", "1")
    worker.handle_message(FakeChannel(calls), METHOD, props(1), b"not json")
    assert calls == [("basic_nack", (), {"delivery_tag": TAG, "requeue": False})]


# ---------------------------------------------------------------- source audit


def test_no_requeue_true_anywhere():
    assert not re.search(r"requeue\s*=\s*True", WORKER_SRC)


def test_never_publishes_to_dlx_or_dlq_directly():
    for m in re.finditer(r"basic_publish\((.*?)\n\s*\)", WORKER_SRC, re.S):
        args = m.group(1)
        assert "DLX" not in args and "DLQ" not in args
        assert "jobs.dlx" not in args and "inference.jobs.dlq" not in args
