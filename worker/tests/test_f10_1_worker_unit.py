"""f10-1: unit tests for torch threads, batch collection and batch processing in worker.py.

Fakes only: no broker, no DB, and never the real model.py.
"""

import json
import logging
import signal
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

IDLE = (None, None, None)
IDS = [
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222",
    "33333333-3333-4333-8333-333333333333",
    "44444444-4444-4444-8444-444444444444",
]


# ---------------------------------------------------------------- fakes


class FakeChannel:
    def __init__(self, calls):
        self.calls = calls

    def __getattr__(self, name):
        def method(*args, **kwargs):
            self.calls.append((name, args, kwargs))

        return method


def props(attempt=None):
    if attempt is None:
        return pika.BasicProperties()
    return pika.BasicProperties(headers={"x-attempt": attempt})


def dlv(tag, job_id, text="great", attempt=None):
    return (
        SimpleNamespace(delivery_tag=tag),
        props(attempt),
        json.dumps({"jobId": job_id, "text": text}).encode(),
    )


def install(
    monkeypatch,
    calls,
    claim=lambda j: True,
    predict=None,
    complete_batch=None,
    mark_failed_exc=None,
):
    def _claim(job_id):
        calls.append(("claim", (job_id,), {}))
        return claim(job_id)

    def _complete(job_id, label, score):
        calls.append(("complete", (job_id, label, score), {}))
        return True

    def _complete_batch(rows):
        calls.append(("complete_batch", (list(rows),), {}))
        if complete_batch:
            return complete_batch(rows)
        return {r[0] for r in rows}

    def _mark_failed(job_id, error):
        calls.append(("mark_failed", (job_id, error), {}))
        if mark_failed_exc:
            raise mark_failed_exc
        return True

    def _predict(texts):
        calls.append(("predict", (list(texts),), {}))
        if predict:
            return predict(texts)
        return [{"label": "POSITIVE", "score": 0.5 + i / 100} for i, _ in enumerate(texts)]

    monkeypatch.setattr(
        worker,
        "db",
        SimpleNamespace(
            claim=_claim, complete=_complete, complete_batch=_complete_batch, mark_failed=_mark_failed
        ),
    )
    monkeypatch.setattr(worker, "model", SimpleNamespace(predict=_predict, load=lambda: None))


@pytest.fixture
def calls():
    return []


def names(calls):
    return [c[0] for c in calls]


def assert_never_requeue(calls):
    for name, _, kw in calls:
        if name in ("basic_nack", "basic_reject"):
            assert kw.get("requeue") is False


@pytest.fixture(autouse=True)
def no_hooks(monkeypatch):
    monkeypatch.delenv("TEST_HOOKS", raising=False)
    monkeypatch.setattr(worker, "MAX_ATTEMPTS", 3)


# ---------------------------------------------------------------- read_config


CONFIG_VARS = ("TORCH_THREADS", "MAX_BATCH_SIZE", "MAX_BATCH_WAIT_MS")


@pytest.fixture
def clean_env(monkeypatch):
    for v in CONFIG_VARS:
        monkeypatch.delenv(v, raising=False)
    return monkeypatch


def test_read_config_defaults(clean_env):
    assert worker.read_config() == (1, 16, 50)


def test_read_config_reads_env(clean_env):
    clean_env.setenv("TORCH_THREADS", "4")
    clean_env.setenv("MAX_BATCH_SIZE", "8")
    clean_env.setenv("MAX_BATCH_WAIT_MS", "0")
    assert worker.read_config() == (4, 8, 0)


@pytest.mark.parametrize("var", CONFIG_VARS)
@pytest.mark.parametrize("value", ["abc", "1.5", "", "1e3", "ten"])
def test_read_config_non_integer_raises(clean_env, var, value):
    clean_env.setenv(var, value)
    with pytest.raises(RuntimeError, match=var):
        worker.read_config()


@pytest.mark.parametrize(
    "var,value",
    [
        ("TORCH_THREADS", "0"),
        ("TORCH_THREADS", "-1"),
        ("MAX_BATCH_SIZE", "0"),
        ("MAX_BATCH_SIZE", "-5"),
        ("MAX_BATCH_WAIT_MS", "-1"),
    ],
)
def test_read_config_out_of_range_raises(clean_env, var, value):
    clean_env.setenv(var, value)
    with pytest.raises(RuntimeError, match=var):
        worker.read_config()


def test_read_config_minimums_are_accepted(clean_env):
    clean_env.setenv("TORCH_THREADS", "1")
    clean_env.setenv("MAX_BATCH_SIZE", "1")
    clean_env.setenv("MAX_BATCH_WAIT_MS", "0")
    assert worker.read_config() == (1, 1, 0)


# ---------------------------------------------------------------- set_torch_threads


def test_set_torch_threads_calls_torch_and_logs_actual_value(monkeypatch, caplog):
    seen = []
    monkeypatch.setattr(
        worker,
        "torch",
        SimpleNamespace(set_num_threads=seen.append, get_num_threads=lambda: 3),
    )
    with caplog.at_level(logging.INFO, logger="worker"):
        worker.set_torch_threads(3)
    assert seen == [3]
    assert "torch threads: 3" in [r.getMessage() for r in caplog.records]


def test_set_torch_threads_real_torch(caplog):
    import torch

    before = torch.get_num_threads()
    try:
        with caplog.at_level(logging.INFO, logger="worker"):
            worker.set_torch_threads(1)
        assert torch.get_num_threads() == 1
        assert "torch threads: 1" in [r.getMessage() for r in caplog.records]
    finally:
        torch.set_num_threads(before)


# ---------------------------------------------------------------- next_message


def test_next_message_uses_consume_with_timeout():
    seen = []
    item = (SimpleNamespace(delivery_tag=1), None, b"x")

    class Ch:
        def consume(self, queue, **kwargs):
            seen.append((queue, kwargs))
            return iter([item, IDLE])

    assert worker.next_message(Ch(), 0.25) is item
    assert seen == [("inference.jobs", {"auto_ack": False, "inactivity_timeout": 0.25})]


def test_next_message_returns_idle_triple():
    class Ch:
        def consume(self, queue, **kwargs):
            return iter([IDLE])

    assert worker.next_message(Ch(), 1.0) == IDLE


# ---------------------------------------------------------------- collect_batch


class Feed:
    """Fake next_message: serves scripted results and records each timeout."""

    def __init__(self, items, on_call=None):
        self.items = list(items)
        self.timeouts = []
        self.on_call = on_call

    def __call__(self, ch, timeout_s):
        self.timeouts.append(timeout_s)
        if self.on_call:
            self.on_call(len(self.timeouts))
        if not self.items:
            return IDLE
        item = self.items.pop(0)
        return IDLE if item is None else item


def msg(tag):
    return (SimpleNamespace(delivery_tag=tag), None, b"{}")


class Clock:
    def __init__(self, values):
        self.values = list(values)
        self.calls = 0

    def __call__(self):
        self.calls += 1
        if len(self.values) > 1:
            return self.values.pop(0)
        return self.values[0]


def test_collect_batch_idle_returns_empty_and_never_reads_clock(monkeypatch):
    feed = Feed([None])
    monkeypatch.setattr(worker, "next_message", feed)

    def clock():
        raise AssertionError("clock read before the first message")

    assert worker.collect_batch(object(), 16, 50, clock=clock) == []
    assert feed.timeouts == [worker.IDLE_TIMEOUT_S]
    assert worker.IDLE_TIMEOUT_S == 1.0


def test_collect_batch_consumer_cancelled_returns_batch_so_far(monkeypatch, caplog):
    items = [msg(1), msg(2)]

    def next_message(ch, timeout_s):
        if not items:
            raise StopIteration  # consume() ended: the broker cancelled the consumer
        return items.pop(0)

    monkeypatch.setattr(worker, "next_message", next_message)
    monkeypatch.setattr(worker, "_stopping", False)
    with caplog.at_level(logging.WARNING, logger="worker"):
        batch = worker.collect_batch(object(), 16, 50, clock=Clock([100.0]))
    assert [m[0].delivery_tag for m in batch] == [1, 2]
    assert worker._stopping is True
    assert "consumer stopped without a signal" in caplog.text


def test_collect_batch_stops_when_full(monkeypatch):
    feed = Feed([msg(1), msg(2), msg(3), msg(4), msg(5)])
    monkeypatch.setattr(worker, "next_message", feed)
    batch = worker.collect_batch(object(), 3, 50, clock=Clock([100.0]))
    assert [m[0].delivery_tag for m in batch] == [1, 2, 3]
    assert feed.timeouts == [1.0, pytest.approx(0.05), pytest.approx(0.05)]
    assert len(feed.items) == 2  # never consumed beyond max_size


def test_collect_batch_stops_at_deadline(monkeypatch):
    feed = Feed([msg(1), msg(2), msg(3), msg(4)])
    monkeypatch.setattr(worker, "next_message", feed)
    # deadline = 10.0 + 0.05; then 10.02 (30 ms left), then 10.06 (past the deadline).
    batch = worker.collect_batch(object(), 16, 50, clock=Clock([10.0, 10.02, 10.06]))
    assert [m[0].delivery_tag for m in batch] == [1, 2]
    assert feed.timeouts[0] == 1.0
    assert feed.timeouts[1] == pytest.approx(0.03)
    assert len(feed.timeouts) == 2


def test_collect_batch_deadline_starts_at_first_message(monkeypatch):
    # The idle wait for the first message must not eat into the batch window.
    t = {"now": 0.0}

    def on_call(n):
        if n == 1:
            t["now"] += 0.9  # first message arrives after 900 ms idle

    feed = Feed([msg(1), msg(2), None], on_call=on_call)
    monkeypatch.setattr(worker, "next_message", feed)
    batch = worker.collect_batch(object(), 16, 50, clock=lambda: t["now"])
    assert [m[0].delivery_tag for m in batch] == [1, 2]
    assert feed.timeouts[1:] == [pytest.approx(0.05), pytest.approx(0.05)]


def test_collect_batch_inactivity_inside_window_closes_batch(monkeypatch):
    feed = Feed([msg(1), msg(2), None, msg(3)])
    monkeypatch.setattr(worker, "next_message", feed)
    batch = worker.collect_batch(object(), 16, 50, clock=Clock([5.0]))
    assert [m[0].delivery_tag for m in batch] == [1, 2]
    assert len(feed.items) == 1  # message 3 is left for the next batch
    assert feed.timeouts == [1.0, pytest.approx(0.05), pytest.approx(0.05)]


def test_collect_batch_zero_wait_returns_first_message_only(monkeypatch):
    feed = Feed([msg(1), msg(2)])
    monkeypatch.setattr(worker, "next_message", feed)
    batch = worker.collect_batch(object(), 16, 0, clock=Clock([5.0]))
    assert [m[0].delivery_tag for m in batch] == [1]
    assert feed.timeouts == [1.0]


def test_collect_batch_size_one_never_waits_for_more(monkeypatch):
    feed = Feed([msg(1), msg(2)])
    monkeypatch.setattr(worker, "next_message", feed)
    batch = worker.collect_batch(object(), 1, 50, clock=Clock([5.0]))
    assert [m[0].delivery_tag for m in batch] == [1]
    assert feed.timeouts == [1.0]


def test_collect_batch_timeouts_are_never_negative_or_above_window(monkeypatch):
    feed = Feed([msg(i) for i in range(1, 20)])
    monkeypatch.setattr(worker, "next_message", feed)
    ticks = iter([0.0, 0.01, 0.02, 0.03, 0.04, 0.049, 0.0499, 0.05, 0.06])
    batch = worker.collect_batch(object(), 16, 50, clock=lambda: next(ticks))
    assert 1 < len(batch) < 16
    assert all(0 <= x <= 0.05 for x in feed.timeouts[1:])


def test_collect_batch_default_clock_is_monotonic():
    import inspect
    import time

    assert inspect.signature(worker.collect_batch).parameters["clock"].default is time.monotonic


def test_collect_batch_returns_full_delivery_triples(monkeypatch):
    p = props(2)
    item = (SimpleNamespace(delivery_tag=9), p, b"body")
    monkeypatch.setattr(worker, "next_message", Feed([item, None]))
    assert worker.collect_batch(object(), 16, 50, clock=Clock([0.0])) == [item]


# ---------------------------------------------------------------- parse


def test_parse_valid_returns_tuple_and_touches_nothing(calls):
    m, _, body = dlv(5, IDS[0], "hello")
    assert worker.parse(FakeChannel(calls), m, body) == (IDS[0], "hello")
    assert calls == []


@pytest.mark.parametrize(
    "body",
    [
        b"not json",
        b"",
        json.dumps({"text": "x"}).encode(),
        json.dumps({"jobId": IDS[0]}).encode(),
        json.dumps({"jobId": 1, "text": "x"}).encode(),
        json.dumps({"jobId": IDS[0], "text": 5}).encode(),
        json.dumps({"jobId": "not-a-uuid", "text": "x"}).encode(),
        json.dumps(["jobId"]).encode(),
    ],
)
def test_parse_malformed_nacks_without_requeue(calls, caplog, body):
    with caplog.at_level(logging.INFO, logger="worker"):
        assert worker.parse(FakeChannel(calls), SimpleNamespace(delivery_tag=5), body) is None
    assert calls == [("basic_nack", (), {"delivery_tag": 5, "requeue": False})]
    assert any(r.getMessage().startswith("malformed message") for r in caplog.records)


# ---------------------------------------------------------------- process_batch


def test_batch_happy_path_order(monkeypatch, calls, caplog):
    install(monkeypatch, calls)
    deliveries = [dlv(1, IDS[0], "a"), dlv(2, IDS[1], "b"), dlv(3, IDS[2], "c")]
    with caplog.at_level(logging.INFO, logger="worker"):
        worker.process_batch(FakeChannel(calls), deliveries)

    assert calls == [
        ("claim", (IDS[0],), {}),
        ("claim", (IDS[1],), {}),
        ("claim", (IDS[2],), {}),
        ("predict", (["a", "b", "c"],), {}),
        (
            "complete_batch",
            ([(IDS[0], "POSITIVE", 0.5), (IDS[1], "POSITIVE", 0.51), (IDS[2], "POSITIVE", 0.52)],),
            {},
        ),
        ("basic_ack", (), {"delivery_tag": 1}),
        ("basic_ack", (), {"delivery_tag": 2}),
        ("basic_ack", (), {"delivery_tag": 3}),
    ]
    msgs = [r.getMessage() for r in caplog.records]
    assert "batch size=3" in msgs
    assert [m for m in msgs if m.startswith("result_written")] == [
        f"result_written job_id={i}" for i in IDS[:3]
    ]


def test_batch_single_delivery_delegates_to_handle_message(monkeypatch, calls, caplog):
    seen = []
    monkeypatch.setattr(worker, "handle_message", lambda *a: seen.append(a))
    ch = FakeChannel(calls)
    d = dlv(1, IDS[0])
    with caplog.at_level(logging.INFO, logger="worker"):
        worker.process_batch(ch, [d])
    assert seen == [(ch, *d)]
    assert "batch size=1" in [r.getMessage() for r in caplog.records]


def test_batch_of_one_matches_old_loop_exactly(monkeypatch):
    a, b = [], []
    install(monkeypatch, a)
    worker.handle_message(FakeChannel(a), *dlv(1, IDS[0], "x"))
    install(monkeypatch, b)
    worker.process_batch(FakeChannel(b), [dlv(1, IDS[0], "x")])
    assert a == b
    assert names(b) == ["claim", "predict", "complete", "basic_ack"]
    assert "complete_batch" not in names(b)


def test_batch_malformed_is_nacked_and_rest_proceed(monkeypatch, calls):
    install(monkeypatch, calls)
    bad = (SimpleNamespace(delivery_tag=2), props(), b"not json")
    worker.process_batch(FakeChannel(calls), [dlv(1, IDS[0], "a"), bad, dlv(3, IDS[1], "b")])
    assert ("basic_nack", (), {"delivery_tag": 2, "requeue": False}) in calls
    assert [c for c in calls if c[0] == "claim"] == [("claim", (IDS[0],), {}), ("claim", (IDS[1],), {})]
    assert [c for c in calls if c[0] == "predict"] == [("predict", (["a", "b"],), {})]
    acks = [c[2]["delivery_tag"] for c in calls if c[0] == "basic_ack"]
    assert acks == [1, 3]
    assert_never_requeue(calls)


def test_batch_duplicate_is_acked_and_skipped(monkeypatch, calls, caplog):
    install(monkeypatch, calls, claim=lambda j: j != IDS[1])
    with caplog.at_level(logging.INFO, logger="worker"):
        worker.process_batch(
            FakeChannel(calls), [dlv(1, IDS[0], "a"), dlv(2, IDS[1], "b"), dlv(3, IDS[2], "c")]
        )
    n = names(calls)
    # The duplicate is acked right after its claim, before predict.
    assert calls[n.index("claim") + 1 : n.index("claim") + 3] == [
        ("claim", (IDS[1],), {}),
        ("basic_ack", (), {"delivery_tag": 2}),
    ]
    assert [c for c in calls if c[0] == "predict"] == [("predict", (["a", "c"],), {})]
    rows = [c for c in calls if c[0] == "complete_batch"][0][1][0]
    assert [r[0] for r in rows] == [IDS[0], IDS[2]]
    assert f"duplicate_skipped job_id={IDS[1]}" in [r.getMessage() for r in caplog.records]


def test_batch_all_duplicates_no_predict(monkeypatch, calls):
    install(monkeypatch, calls, claim=lambda j: False)
    worker.process_batch(FakeChannel(calls), [dlv(1, IDS[0]), dlv(2, IDS[1])])
    assert "predict" not in names(calls)
    assert "complete_batch" not in names(calls)
    assert [c[2]["delivery_tag"] for c in calls if c[0] == "basic_ack"] == [1, 2]


def test_batch_injected_failure_retries_only_that_message(monkeypatch, calls):
    monkeypatch.setenv("TEST_HOOKS", "1")
    install(monkeypatch, calls)
    worker.process_batch(
        FakeChannel(calls),
        [dlv(1, IDS[0], "a"), dlv(2, IDS[1], "__FAIL__", attempt=1), dlv(3, IDS[2], "c")],
    )
    pubs = [c for c in calls if c[0] == "basic_publish"]
    assert len(pubs) == 1
    assert pubs[0][2]["properties"].headers == {"x-attempt": 2}
    assert json.loads(pubs[0][2]["body"])["jobId"] == IDS[1]
    n = names(calls)
    # Republish then ack for the failed one, before the batch predict.
    assert calls[n.index("basic_publish") + 1] == ("basic_ack", (), {"delivery_tag": 2})
    assert n.index("basic_publish") < n.index("predict")
    assert [c for c in calls if c[0] == "predict"] == [("predict", (["a", "c"],), {})]
    rows = [c for c in calls if c[0] == "complete_batch"][0][1][0]
    assert [r[0] for r in rows] == [IDS[0], IDS[2]]
    assert [c[2]["delivery_tag"] for c in calls if c[0] == "basic_ack"] == [2, 1, 3]
    assert "mark_failed" not in n


def test_batch_injected_failure_last_attempt_dead_letters_only_that_message(monkeypatch, calls):
    monkeypatch.setenv("TEST_HOOKS", "1")
    install(monkeypatch, calls)
    worker.process_batch(
        FakeChannel(calls), [dlv(1, IDS[0], "a"), dlv(2, IDS[1], "__FAIL__", attempt=3)]
    )
    assert [c for c in calls if c[0] == "mark_failed"] == [
        ("mark_failed", (IDS[1], "RuntimeError: injected failure"), {})
    ]
    n = names(calls)
    assert n.index("mark_failed") < n.index("basic_nack")
    assert ("basic_nack", (), {"delivery_tag": 2, "requeue": False}) in calls
    assert [c for c in calls if c[0] == "predict"] == [("predict", (["a"],), {})]
    assert [c[2]["delivery_tag"] for c in calls if c[0] == "basic_ack"] == [1]
    assert_never_requeue(calls)


def test_batch_injected_failure_ignored_without_test_hooks(monkeypatch, calls):
    install(monkeypatch, calls)
    worker.process_batch(FakeChannel(calls), [dlv(1, IDS[0], "__FAIL__"), dlv(2, IDS[1], "b")])
    assert [c for c in calls if c[0] == "predict"] == [("predict", (["__FAIL__", "b"],), {})]
    assert "basic_publish" not in names(calls)


def test_batch_all_injected_failures_no_predict(monkeypatch, calls):
    monkeypatch.setenv("TEST_HOOKS", "1")
    install(monkeypatch, calls)
    worker.process_batch(
        FakeChannel(calls), [dlv(1, IDS[0], "__FAIL__"), dlv(2, IDS[1], "__FAIL__")]
    )
    assert "predict" not in names(calls)
    assert "complete_batch" not in names(calls)
    assert names(calls).count("basic_publish") == 2


@pytest.mark.parametrize("where", ["predict", "count", "complete_batch"])
def test_batch_failure_retries_every_claimed_message(monkeypatch, calls, where):
    kw = {}
    if where == "predict":
        kw["predict"] = lambda texts: (_ for _ in ()).throw(RuntimeError("boom"))
    elif where == "count":
        kw["predict"] = lambda texts: [{"label": "POSITIVE", "score": 0.9}]
    else:
        kw["complete_batch"] = lambda rows: (_ for _ in ()).throw(RuntimeError("db"))
    install(monkeypatch, calls, **kw)

    worker.process_batch(
        FakeChannel(calls),
        [dlv(1, IDS[0], "a", attempt=1), dlv(2, IDS[1], "b", attempt=2), dlv(3, IDS[2], "c")],
    )
    n = names(calls)
    if where != "complete_batch":
        assert "complete_batch" not in n
    pubs = [c for c in calls if c[0] == "basic_publish"]
    assert [p[2]["properties"].headers for p in pubs] == [
        {"x-attempt": 2},
        {"x-attempt": 3},
        {"x-attempt": 2},
    ]
    # Each message: republish then ack; no ack before the failure.
    after = n[n.index("basic_publish") :]
    assert after == ["basic_publish", "basic_ack"] * 3
    assert [c[2]["delivery_tag"] for c in calls if c[0] == "basic_ack"] == [1, 2, 3]
    assert "mark_failed" not in n
    assert_never_requeue(calls)


@pytest.mark.parametrize(
    "where,err",
    [("predict", "RuntimeError: boom"), ("count", "ValueError"), ("complete_batch", "RuntimeError: db")],
)
def test_batch_failure_on_last_attempt_dead_letters_each(monkeypatch, calls, where, err):
    kw = {}
    if where == "predict":
        kw["predict"] = lambda texts: (_ for _ in ()).throw(RuntimeError("boom"))
    elif where == "count":
        kw["predict"] = lambda texts: []
    else:
        kw["complete_batch"] = lambda rows: (_ for _ in ()).throw(RuntimeError("db"))
    install(monkeypatch, calls, **kw)

    worker.process_batch(
        FakeChannel(calls), [dlv(1, IDS[0], "a", attempt=3), dlv(2, IDS[1], "b", attempt=3)]
    )
    mf = [c for c in calls if c[0] == "mark_failed"]
    assert [c[1][0] for c in mf] == [IDS[0], IDS[1]]
    assert all(c[1][1].startswith(err) for c in mf)
    tail = [c for c in calls if c[0] in ("mark_failed", "basic_nack", "basic_ack", "basic_publish")]
    assert [c[0] for c in tail] == ["mark_failed", "basic_nack", "mark_failed", "basic_nack"]
    assert ("basic_nack", (), {"delivery_tag": 1, "requeue": False}) in calls
    assert ("basic_nack", (), {"delivery_tag": 2, "requeue": False}) in calls
    assert_never_requeue(calls)


def test_batch_acks_only_after_commit_and_logs_per_written(monkeypatch, calls, caplog):
    install(monkeypatch, calls, complete_batch=lambda rows: {IDS[0]})
    with caplog.at_level(logging.INFO, logger="worker"):
        worker.process_batch(FakeChannel(calls), [dlv(1, IDS[0], "a"), dlv(2, IDS[1], "b")])
    n = names(calls)
    assert all(i > n.index("complete_batch") for i, x in enumerate(n) if x == "basic_ack")
    assert [c[2]["delivery_tag"] for c in calls if c[0] == "basic_ack"] == [1, 2]
    msgs = [r.getMessage() for r in caplog.records]
    assert f"result_written job_id={IDS[0]}" in msgs
    assert f"duplicate_skipped job_id={IDS[1]}" in msgs
    assert f"result_written job_id={IDS[1]}" not in msgs


def test_batch_ack_failure_never_triggers_retry(monkeypatch, calls):
    install(monkeypatch, calls)

    class AckBoom(FakeChannel):
        def basic_ack(self, **kw):
            calls.append(("basic_ack", (), kw))
            raise RuntimeError("channel closed")

    with pytest.raises(RuntimeError, match="channel closed"):
        worker.process_batch(AckBoom(calls), [dlv(1, IDS[0]), dlv(2, IDS[1])])
    n = names(calls)
    assert "basic_publish" not in n
    assert "mark_failed" not in n


def test_batch_handle_failure_error_propagates(monkeypatch, calls):
    install(
        monkeypatch,
        calls,
        predict=lambda t: (_ for _ in ()).throw(RuntimeError("boom")),
        mark_failed_exc=OSError("db down"),
    )
    with pytest.raises(OSError):
        worker.process_batch(
            FakeChannel(calls), [dlv(1, IDS[0], attempt=3), dlv(2, IDS[1], attempt=3)]
        )
    n = names(calls)
    assert "basic_ack" not in n
    assert "basic_nack" not in n


def test_batch_claim_error_propagates_without_ack(monkeypatch, calls):
    def claim(j):
        raise OSError("db down")

    install(monkeypatch, calls, claim=claim)
    with pytest.raises(OSError):
        worker.process_batch(FakeChannel(calls), [dlv(1, IDS[0]), dlv(2, IDS[1])])
    assert "basic_ack" not in names(calls)
    assert "basic_nack" not in names(calls)


def test_batch_only_malformed_does_nothing_else(monkeypatch, calls):
    install(monkeypatch, calls)
    bad1 = (SimpleNamespace(delivery_tag=1), props(), b"x")
    bad2 = (SimpleNamespace(delivery_tag=2), props(), b"{}")
    worker.process_batch(FakeChannel(calls), [bad1, bad2])
    assert names(calls) == ["basic_nack", "basic_nack"]
    assert_never_requeue(calls)


# ---------------------------------------------------------------- main


class MainChannel(FakeChannel):
    def consume(self, queue, **kw):
        self.calls.append(("consume", (queue,), kw))
        worker._stopping = True
        return iter([IDLE])


def setup_main(monkeypatch, calls):
    ch = MainChannel(calls)

    class Conn:
        def channel(self):
            return ch

        def close(self):
            calls.append(("close", (), {}))

    monkeypatch.setattr(worker, "_stopping", False)
    monkeypatch.setattr(worker, "_conn", None)
    monkeypatch.setattr(worker, "_ch", None)
    monkeypatch.setenv("RABBITMQ_URL", "amqp://u:p@127.0.0.1:1/")
    monkeypatch.setattr(worker.signal, "signal", lambda s, h: None)
    monkeypatch.setattr(logging, "basicConfig", lambda **kw: None)
    monkeypatch.setattr(
        worker,
        "torch",
        SimpleNamespace(
            set_num_threads=lambda n: calls.append(("set_num_threads", (n,), {})),
            get_num_threads=lambda: 2,
        ),
    )
    monkeypatch.setattr(
        worker,
        "model",
        SimpleNamespace(load=lambda: calls.append(("load", (), {})), predict=None),
    )

    def connect(url):
        calls.append(("connect", (), {}))
        return Conn()

    monkeypatch.setattr(worker, "connect_with_retry", connect)
    monkeypatch.setattr(worker, "declare_topology", lambda c: calls.append(("declare", (), {})))
    return ch


def test_main_startup_order(monkeypatch, calls, caplog):
    setup_main(monkeypatch, calls)
    monkeypatch.setenv("TORCH_THREADS", "2")
    monkeypatch.setenv("MAX_BATCH_SIZE", "5")
    monkeypatch.setenv("MAX_BATCH_WAIT_MS", "50")
    with caplog.at_level(logging.INFO, logger="worker"):
        worker.main()
    assert names(calls) == [
        "set_num_threads",
        "load",
        "connect",
        "declare",
        "basic_qos",
        "consume",
        "close",
    ]
    assert ("set_num_threads", (2,), {}) in calls
    assert ("basic_qos", (), {"prefetch_count": 5}) in calls
    msgs = [r.getMessage() for r in caplog.records]
    assert msgs.index("torch threads: 2") < msgs.index("worker ready queue=inference.jobs")
    assert msgs[-1] == "shutdown complete"


@pytest.mark.parametrize("var,value", [("TORCH_THREADS", "x"), ("MAX_BATCH_SIZE", "0")])
def test_main_bad_config_fails_before_threads_load_and_connect(monkeypatch, calls, var, value):
    setup_main(monkeypatch, calls)
    monkeypatch.setenv(var, value)
    with pytest.raises(RuntimeError, match=var):
        worker.main()
    assert calls == []


def test_main_passes_config_to_collect_batch_and_processes_non_empty(monkeypatch, calls):
    setup_main(monkeypatch, calls)
    monkeypatch.setenv("MAX_BATCH_SIZE", "9")
    monkeypatch.setenv("MAX_BATCH_WAIT_MS", "77")
    batches = [[], [msg(1), msg(2)], []]
    seen_args, processed = [], []

    def collect(ch, max_size, max_wait_ms, *a, **k):
        seen_args.append((max_size, max_wait_ms))
        b = batches.pop(0)
        if not batches:
            worker._on_signal(signal.SIGTERM, None)
        return b

    monkeypatch.setattr(worker, "collect_batch", collect)
    monkeypatch.setattr(worker, "process_batch", lambda ch, d: processed.append(len(d)))
    worker.main()
    assert seen_args == [(9, 77)] * 3
    assert processed == [2]
