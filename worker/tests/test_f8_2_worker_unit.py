"""f8-2: unit tests for graceful shutdown in the worker.

Updated for f10-1: the consumer is a channel.consume loop that checks the _stopping
flag between batches; the signal handler only sets the flag (no stop_consuming).

Fakes only: no broker, no DB, no real signal handlers, and never the real model.py.
"""

import json
import logging
import signal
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

SECRET = "hunter2-supersecret-pw"
FAKE_URL = f"amqp://app:{SECRET}@127.0.0.1:1/"
IDLE = (None, None, None)


class FakeChannel:
    """consume() serves one scripted step per call; a callable step runs first, then idles."""

    def __init__(self, events, script=()):
        self.events = events
        self.script = list(script)

    def basic_qos(self, **kwargs):
        self.events.append(("basic_qos", kwargs))

    def consume(self, queue, auto_ack, inactivity_timeout):
        self.events.append(
            ("consume", {"queue": queue, "auto_ack": auto_ack, "inactivity_timeout": inactivity_timeout})
        )
        if not self.script:
            raise AssertionError("consume called after the script ran out (loop did not stop)")
        step = self.script.pop(0)
        if callable(step):
            step = step()
        return iter([step if step is not None else IDLE])

    def __getattr__(self, name):
        def method(*args, **kwargs):
            self.events.append((name, kwargs))

        return method


class FakeConnection:
    def __init__(self, events, close_exc=None):
        self.events = events
        self.close_exc = close_exc

    def channel(self):
        return self.ch

    def close(self):
        self.events.append(("conn.close",))
        if self.close_exc:
            raise self.close_exc

    def __getattr__(self, name):
        def method(*args, **kwargs):
            self.events.append((name, kwargs))

        return method


@pytest.fixture(autouse=True)
def reset_state(monkeypatch):
    monkeypatch.setattr(worker, "_conn", None)
    monkeypatch.setattr(worker, "_ch", None)
    monkeypatch.setattr(worker, "_stopping", False)
    yield


@pytest.fixture
def events():
    return []


def setup_main(monkeypatch, events, script=(), close_exc=None):
    conn = FakeConnection(events, close_exc=close_exc)
    ch = FakeChannel(events, script=script)
    conn.ch = ch
    installed = {}

    def fake_signal(signum, handler):
        events.append(("signal", signum))
        installed[signum] = handler

    monkeypatch.setenv("RABBITMQ_URL", FAKE_URL)
    monkeypatch.setenv("TORCH_THREADS", "1")
    monkeypatch.setenv("MAX_BATCH_SIZE", "16")
    # Long window: a batch closes only on the scripted idle step, never on wall-clock timing.
    monkeypatch.setenv("MAX_BATCH_WAIT_MS", "10000")
    monkeypatch.setattr(worker.signal, "signal", fake_signal)
    monkeypatch.setattr(
        worker,
        "torch",
        SimpleNamespace(set_num_threads=lambda n: None, get_num_threads=lambda: 1),
    )
    monkeypatch.setattr(worker.model, "load", lambda: events.append(("model.load",)))
    monkeypatch.setattr(worker, "connect_with_retry", lambda url: conn)
    monkeypatch.setattr(worker, "declare_topology", lambda c: events.append(("declare",)))
    monkeypatch.setattr(logging, "basicConfig", lambda **kw: None)
    return conn, ch, installed


def delivery(tag, job_id="6f1c2b9e-3d4a-4e8b-9c7d-1a2b3c4d5e6f", text="great"):
    return (
        SimpleNamespace(delivery_tag=tag),
        None,
        json.dumps({"jobId": job_id, "text": text}).encode(),
    )


# ---------- _on_signal ----------


@pytest.mark.parametrize("signum,name", [(signal.SIGTERM, "SIGTERM"), (signal.SIGINT, "SIGINT")])
def test_on_signal_only_sets_stopping_flag(monkeypatch, events, caplog, signum, name):
    conn = FakeConnection(events)
    ch = FakeChannel(events)
    monkeypatch.setattr(worker, "_conn", conn)
    monkeypatch.setattr(worker, "_ch", ch)

    with caplog.at_level(logging.INFO, logger="worker"):
        worker._on_signal(signum, None)

    assert worker._stopping is True
    # No broker calls from the handler: no add_callback_threadsafe, no stop_consuming.
    assert events == []
    msgs = [r.getMessage() for r in caplog.records]
    assert f"shutdown started signal={name}" in msgs


def test_on_signal_second_signal_is_ignored(monkeypatch, events, caplog):
    monkeypatch.setattr(worker, "_conn", FakeConnection(events))
    monkeypatch.setattr(worker, "_ch", FakeChannel(events))

    with caplog.at_level(logging.INFO, logger="worker"):
        worker._on_signal(signal.SIGTERM, None)
        worker._on_signal(signal.SIGTERM, None)
        worker._on_signal(signal.SIGINT, None)

    assert worker._stopping is True
    assert events == []
    started = [r for r in caplog.records if r.getMessage().startswith("shutdown started")]
    assert len(started) == 1


def test_on_signal_works_before_main_sets_connection(caplog):
    # _conn/_ch are None: the handler must not touch them.
    with caplog.at_level(logging.INFO, logger="worker"):
        worker._on_signal(signal.SIGTERM, None)
    assert worker._stopping is True


def test_module_state_defaults():
    import importlib

    fresh = importlib.reload(worker)
    assert fresh._conn is None
    assert fresh._ch is None
    assert fresh._stopping is False


# ---------- main() ----------


def test_main_installs_handlers_after_qos_and_before_consume_loop(monkeypatch, events):
    holder = {}

    def fire():
        holder["installed"][signal.SIGTERM](signal.SIGTERM, None)
        return None

    conn, ch, installed = setup_main(monkeypatch, events, script=[fire])
    holder["installed"] = installed

    worker.main()

    names = [e[0] for e in events]
    qos = names.index("basic_qos")
    sigs = [i for i, e in enumerate(events) if e[0] == "signal"]
    first_consume = names.index("consume")
    assert [events[i][1] for i in sigs] == [signal.SIGTERM, signal.SIGINT]
    assert all(qos < i < first_consume for i in sigs)
    assert installed[signal.SIGTERM] is worker._on_signal
    assert installed[signal.SIGINT] is worker._on_signal
    assert worker._conn is conn
    assert worker._ch is ch
    assert "basic_consume" not in names
    assert "start_consuming" not in names


def test_main_with_stopping_already_set_never_consumes_and_closes(monkeypatch, events, caplog):
    setup_main(monkeypatch, events)
    # As the signal handler would; monkeypatch restores it afterwards.
    monkeypatch.setattr(worker, "_stopping", True)

    with caplog.at_level(logging.INFO, logger="worker"):
        result = worker.main()

    assert result is None
    names = [e[0] for e in events]
    assert "consume" not in names
    assert names.count("conn.close") == 1
    msgs = [r.getMessage() for r in caplog.records]
    assert msgs[-1] == "shutdown complete"


def test_main_full_signal_flow_mid_batch(monkeypatch, events, caplog):
    """SIGTERM mid-batch -> batch finishes -> loop exits -> close -> complete."""
    holder = {}

    def fake_process_batch(ch, deliveries):
        events.append(("process_batch", len(deliveries)))
        holder["installed"][signal.SIGTERM](signal.SIGTERM, None)
        events.append(("process_batch:returned",))

    conn, ch, installed = setup_main(monkeypatch, events, script=[delivery(1), delivery(2), None])
    holder["installed"] = installed
    monkeypatch.setattr(worker, "process_batch", fake_process_batch)

    with caplog.at_level(logging.INFO, logger="worker"):
        worker.main()

    names = [e[0] for e in events]
    assert ("process_batch", 2) in events
    assert names.index("process_batch") < names.index("process_batch:returned")
    assert names.index("process_batch:returned") < names.index("conn.close")
    # No consume after the signal: the loop exits as soon as the batch returns.
    assert names.count("consume") == 3
    assert max(i for i, n in enumerate(names) if n == "consume") < names.index("process_batch")
    msgs = [r.getMessage() for r in caplog.records]
    shutdown_lines = [m for m in msgs if m.startswith("shutdown")]
    assert shutdown_lines == ["shutdown started signal=SIGTERM", "shutdown complete"]
    assert msgs[-1] == "shutdown complete"


def test_main_close_failure_is_logged_by_type_and_still_completes(monkeypatch, events, caplog):
    exc = ConnectionError(f"broker gone {FAKE_URL}")
    setup_main(monkeypatch, events, close_exc=exc)
    # As the signal handler would; monkeypatch restores it afterwards.
    monkeypatch.setattr(worker, "_stopping", True)

    with caplog.at_level(logging.INFO, logger="worker"):
        worker.main()  # must not raise

    msgs = [r.getMessage() for r in caplog.records]
    assert "connection close failed error=ConnectionError" in msgs
    assert msgs[-1] == "shutdown complete"
    text = "\n".join(msgs)
    assert SECRET not in text
    assert "amqp://" not in text
    assert "broker gone" not in text


def test_main_keeps_looping_on_idle_until_signal(monkeypatch, events, caplog):
    holder = {}

    def fire():
        holder["installed"][signal.SIGTERM](signal.SIGTERM, None)
        return None

    _, _, installed = setup_main(monkeypatch, events, script=[None, None, None, fire])
    holder["installed"] = installed
    batches = []
    monkeypatch.setattr(worker, "process_batch", lambda ch, d: batches.append(d))

    with caplog.at_level(logging.INFO, logger="worker"):
        worker.main()

    consumes = [e[1] for e in events if e[0] == "consume"]
    assert len(consumes) == 4
    # Each idle wait is bounded so the loop can notice the flag.
    assert all(c["inactivity_timeout"] == worker.IDLE_TIMEOUT_S for c in consumes)
    assert all(c["queue"] == "inference.jobs" and c["auto_ack"] is False for c in consumes)
    assert batches == []  # empty batches are never processed
    names = [e[0] for e in events]
    assert names.count("conn.close") == 1
    msgs = [r.getMessage() for r in caplog.records]
    assert "consumer stopped without a signal" not in msgs
    assert msgs[-1] == "shutdown complete"


def test_main_loop_exception_propagates_without_ack(monkeypatch, events):
    def broken():
        raise RuntimeError("channel closed")

    setup_main(monkeypatch, events, script=[broken])
    with pytest.raises(RuntimeError, match="channel closed"):
        worker.main()
    names = [e[0] for e in events]
    assert "basic_ack" not in names
    assert "basic_nack" not in names


def test_main_never_nacks_or_requeues_on_shutdown(monkeypatch, events):
    """A real batch interrupted by SIGTERM during predict still commits and acks every message."""
    holder = {}
    ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"]

    def predict(texts):
        events.append(("predict", texts))
        holder["installed"][signal.SIGTERM](signal.SIGTERM, None)
        return [{"label": "POSITIVE", "score": 0.9} for _ in texts]

    def complete_batch(rows):
        events.append(("complete_batch", rows))
        return {r[0] for r in rows}

    _, _, installed = setup_main(
        monkeypatch, events, script=[delivery(1, ids[0]), delivery(2, ids[1]), None]
    )
    holder["installed"] = installed
    monkeypatch.setattr(worker.model, "predict", predict)
    monkeypatch.setattr(
        worker,
        "db",
        SimpleNamespace(claim=lambda j: True, complete_batch=complete_batch, mark_failed=None),
    )

    worker.main()

    names = [e[0] for e in events]
    assert "basic_nack" not in names
    assert "basic_reject" not in names
    assert "basic_recover" not in names
    acks = [e[1] for e in events if e[0] == "basic_ack"]
    assert acks == [{"delivery_tag": 1}, {"delivery_tag": 2}]
    assert names.index("complete_batch") < names.index("basic_ack")
    assert max(i for i, n in enumerate(names) if n == "basic_ack") < names.index("conn.close")
