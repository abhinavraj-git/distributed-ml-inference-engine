"""f8-2: unit tests for graceful shutdown in the worker.

Fakes only: no broker, no DB, no real signal handlers, and never the real model.py.
"""

import logging
import signal
import sys
import types

import pytest

if "model" not in sys.modules:
    _fake_model = types.ModuleType("model")
    _fake_model.load = lambda: None
    _fake_model.predict = lambda texts: [{"label": "POSITIVE", "score": 0.9} for _ in texts]
    sys.modules["model"] = _fake_model

import worker  # noqa: E402

SECRET = "hunter2-supersecret-pw"
FAKE_URL = f"amqp://app:{SECRET}@127.0.0.1:1/"


class FakeChannel:
    def __init__(self, events, on_start=None):
        self.events = events
        self.on_start = on_start

    def basic_qos(self, **kwargs):
        self.events.append(("basic_qos", kwargs))

    def basic_consume(self, **kwargs):
        self.events.append(("basic_consume", kwargs))

    def start_consuming(self):
        self.events.append(("start_consuming",))
        if self.on_start:
            self.on_start()
        self.events.append(("start_consuming:returned",))

    def stop_consuming(self):
        self.events.append(("stop_consuming",))


class FakeConnection:
    def __init__(self, events, close_exc=None):
        self.events = events
        self.close_exc = close_exc
        self.callbacks = []

    def channel(self):
        return self.ch

    def add_callback_threadsafe(self, cb):
        self.events.append(("add_callback_threadsafe", cb))
        self.callbacks.append(cb)

    def close(self):
        self.events.append(("conn.close",))
        if self.close_exc:
            raise self.close_exc

    def run_callbacks(self):
        cbs, self.callbacks = self.callbacks, []
        for cb in cbs:
            cb()


@pytest.fixture(autouse=True)
def reset_state(monkeypatch):
    monkeypatch.setattr(worker, "_conn", None)
    monkeypatch.setattr(worker, "_ch", None)
    monkeypatch.setattr(worker, "_stopping", False)
    yield


@pytest.fixture
def events():
    return []


def setup_main(monkeypatch, events, on_start=None, close_exc=None):
    conn = FakeConnection(events, close_exc=close_exc)
    ch = FakeChannel(events, on_start=on_start)
    conn.ch = ch
    installed = {}

    def fake_signal(signum, handler):
        events.append(("signal", signum))
        installed[signum] = handler

    monkeypatch.setenv("RABBITMQ_URL", FAKE_URL)
    monkeypatch.setattr(worker.signal, "signal", fake_signal)
    monkeypatch.setattr(worker.model, "load", lambda: events.append(("model.load",)))
    monkeypatch.setattr(worker, "connect_with_retry", lambda url: conn)
    monkeypatch.setattr(worker, "declare_topology", lambda c: events.append(("declare",)))
    monkeypatch.setattr(logging, "basicConfig", lambda **kw: None)
    return conn, ch, installed


# ---------- _on_signal ----------


@pytest.mark.parametrize("signum,name", [(signal.SIGTERM, "SIGTERM"), (signal.SIGINT, "SIGINT")])
def test_on_signal_schedules_stop_consuming_threadsafe(monkeypatch, events, caplog, signum, name):
    conn = FakeConnection(events)
    ch = FakeChannel(events)
    monkeypatch.setattr(worker, "_conn", conn)
    monkeypatch.setattr(worker, "_ch", ch)

    with caplog.at_level(logging.INFO, logger="worker"):
        worker._on_signal(signum, None)

    assert worker._stopping is True
    # Only scheduled, never called directly from the handler.
    assert [e[0] for e in events] == ["add_callback_threadsafe"]
    assert events[0][1] == ch.stop_consuming
    conn.run_callbacks()
    assert events[-1] == ("stop_consuming",)
    msgs = [r.getMessage() for r in caplog.records]
    assert f"shutdown started signal={name}" in msgs


def test_on_signal_second_signal_is_ignored(monkeypatch, events, caplog):
    conn = FakeConnection(events)
    monkeypatch.setattr(worker, "_conn", conn)
    monkeypatch.setattr(worker, "_ch", FakeChannel(events))

    with caplog.at_level(logging.INFO, logger="worker"):
        worker._on_signal(signal.SIGTERM, None)
        worker._on_signal(signal.SIGTERM, None)
        worker._on_signal(signal.SIGINT, None)

    assert len(conn.callbacks) == 1
    started = [r for r in caplog.records if r.getMessage().startswith("shutdown started")]
    assert len(started) == 1


def test_module_state_defaults():
    import importlib

    fresh = importlib.reload(worker)
    assert fresh._conn is None
    assert fresh._ch is None
    assert fresh._stopping is False


# ---------- main() ----------


def test_main_installs_handlers_after_consume_and_before_start(monkeypatch, events):
    conn, ch, installed = setup_main(monkeypatch, events)

    worker.main()

    names = [e[0] for e in events]
    consume = names.index("basic_consume")
    sigs = [i for i, e in enumerate(events) if e[0] == "signal"]
    start = names.index("start_consuming")
    assert [events[i][1] for i in sigs] == [signal.SIGTERM, signal.SIGINT]
    assert all(consume < i < start for i in sigs)
    assert installed[signal.SIGTERM] is worker._on_signal
    assert installed[signal.SIGINT] is worker._on_signal
    assert worker._conn is conn
    assert worker._ch is ch


def test_main_closes_connection_after_start_consuming_returns(monkeypatch, events, caplog):
    conn, ch, _ = setup_main(monkeypatch, events)
    # As the signal handler would; monkeypatch restores it afterwards.
    monkeypatch.setattr(worker, "_stopping", True)

    with caplog.at_level(logging.INFO, logger="worker"):
        result = worker.main()

    assert result is None
    names = [e[0] for e in events]
    assert names.index("start_consuming:returned") < names.index("conn.close")
    assert names.count("conn.close") == 1
    msgs = [r.getMessage() for r in caplog.records]
    assert msgs[-1] == "shutdown complete"


def test_main_full_signal_flow(monkeypatch, events, caplog):
    """SIGTERM mid-consume -> stop_consuming via pika callback -> close -> complete."""
    holder = {}

    def on_start():
        installed = holder["installed"]
        installed[signal.SIGTERM](signal.SIGTERM, None)
        # pika runs the scheduled callback from its event dispatch.
        holder["conn"].run_callbacks()

    conn, ch, installed = setup_main(monkeypatch, events, on_start=on_start)
    holder["installed"] = installed
    holder["conn"] = conn

    with caplog.at_level(logging.INFO, logger="worker"):
        worker.main()

    names = [e[0] for e in events]
    assert names.index("add_callback_threadsafe") < names.index("stop_consuming")
    assert names.index("stop_consuming") < names.index("start_consuming:returned")
    assert names.index("start_consuming:returned") < names.index("conn.close")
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


def test_main_without_signal_warns_and_still_closes(monkeypatch, events, caplog):
    setup_main(monkeypatch, events)
    assert worker._stopping is False

    with caplog.at_level(logging.INFO, logger="worker"):
        worker.main()

    names = [e[0] for e in events]
    assert names.count("conn.close") == 1
    assert names.index("start_consuming:returned") < names.index("conn.close")
    msgs = [r.getMessage() for r in caplog.records]
    assert "shutdown complete" not in msgs
    warning = [r for r in caplog.records if r.getMessage() == "consumer stopped without a signal"]
    assert len(warning) == 1
    assert warning[0].levelno == logging.WARNING


def test_main_never_nacks_or_requeues_on_shutdown(monkeypatch, events):
    def on_start():
        worker._on_signal(signal.SIGTERM, None)
        conn.run_callbacks()

    conn, ch, _ = setup_main(monkeypatch, events, on_start=on_start)
    worker.main()
    names = [e[0] for e in events]
    assert "basic_nack" not in names
    assert "basic_reject" not in names
    assert "basic_recover" not in names
