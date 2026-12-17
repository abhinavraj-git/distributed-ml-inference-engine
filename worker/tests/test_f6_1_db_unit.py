"""f6-1: unit tests for the guarded, idempotent claim/complete in worker/db.py.

psycopg.connect is faked; no database is touched.
"""

import inspect
import re

import pytest

import db


class FakeCursor:
    def __init__(self, conn, row):
        self.conn = conn
        self.row = row

    def fetchone(self):
        self.conn.events.append("fetchone")
        return self.row


class FakeConn:
    def __init__(self, row):
        self.row = row
        self.calls = []
        self.events = []
        self.entered = False
        self.exited = False
        self.exit_exc = "unset"

    def __enter__(self):
        self.entered = True
        return self

    def __exit__(self, exc_type, exc, tb):
        self.exited = True
        self.exit_exc = exc_type
        self.events.append("exit")
        return False

    def execute(self, query, params=None):
        assert self.entered and not self.exited, "execute called outside `with`"
        self.calls.append((query, params))
        self.events.append("execute")
        return FakeCursor(self, self.row)

    def commit(self):
        assert self.entered and not self.exited, "commit called outside `with`"
        self.events.append("commit")


@pytest.fixture
def fake(monkeypatch):
    state = {"conns": [], "row": ("some-id",)}

    def connect(url, *args, **kwargs):
        conn = FakeConn(state["row"])
        state["conns"].append(conn)
        return conn

    monkeypatch.setenv("DATABASE_URL", "postgresql://u:p@h:5432/d")
    monkeypatch.setattr(db.psycopg, "connect", connect)
    return state


def _norm(sql):
    return " ".join(sql.split())


def _only_conn(state):
    assert len(state["conns"]) == 1
    conn = state["conns"][0]
    assert conn.exited and conn.exit_exc is None
    assert len(conn.calls) == 1
    return conn


def _run(call):
    if call == "claim":
        return db.claim("job-1")
    return db.complete("job-1", "POSITIVE", 0.9)


def test_claim_sql_guards_on_queued_or_processing(fake):
    db.claim("job-1")
    sql, params = _only_conn(fake).calls[0]
    n = _norm(sql)
    assert n.startswith("UPDATE jobs SET status = 'processing'")
    assert "attempts = attempts + 1" in n
    assert "started_at = now()" in n
    assert re.search(r"WHERE id = %s AND status IN \('queued', 'processing'\)", n)
    assert n.endswith("RETURNING id")
    assert "'done'" not in n and "'failed'" not in n
    assert tuple(params) == ("job-1",)


def test_complete_sql_guards_on_not_done(fake):
    db.complete("job-2", "NEGATIVE", 0.75)
    sql, params = _only_conn(fake).calls[0]
    n = _norm(sql)
    assert n.startswith("UPDATE jobs SET status = 'done'")
    assert "label = %s" in n and "score = %s" in n and "completed_at = now()" in n
    assert re.search(r"WHERE id = %s AND status <> 'done'", n)
    assert n.endswith("RETURNING id")
    assert tuple(params) == ("NEGATIVE", 0.75, "job-2")


@pytest.mark.parametrize("call", ["claim", "complete"])
def test_status_literals_in_sql_not_params(fake, call):
    _run(call)
    sql, params = _only_conn(fake).calls[0]
    for p in params:
        assert p not in ("queued", "processing", "done", "failed")
    # Only %s placeholders; no f-string/format/named params.
    assert "{" not in sql and "%(" not in sql
    assert re.findall(r"%\w", sql) == ["%s"] * sql.count("%")


def test_values_not_interpolated(fake):
    db.complete("id-'x", "lab'el", 0.5)
    sql, _ = _only_conn(fake).calls[0]
    assert "id-'x" not in sql and "lab'el" not in sql and "0.5" not in sql


@pytest.mark.parametrize("call", ["claim", "complete"])
@pytest.mark.parametrize("row,expected", [(("some-id",), True), (None, False)])
def test_returns_bool_from_returning_row(fake, call, row, expected):
    fake["row"] = row
    result = _run(call)
    assert result is expected


@pytest.mark.parametrize("call", ["claim", "complete"])
@pytest.mark.parametrize("row", [("some-id",), None])
def test_explicit_commit_after_fetch_inside_with(fake, call, row):
    fake["row"] = row
    _run(call)
    conn = _only_conn(fake)
    assert conn.events == ["execute", "fetchone", "commit", "exit"]


@pytest.mark.parametrize("call", ["claim", "complete"])
def test_execute_error_does_not_commit(monkeypatch, call):
    conns = []

    class Boom(FakeConn):
        def execute(self, query, params=None):
            raise RuntimeError("db down")

    def connect(url, *a, **k):
        c = Boom(None)
        conns.append(c)
        return c

    monkeypatch.setenv("DATABASE_URL", "postgresql://u:p@h:5432/d")
    monkeypatch.setattr(db.psycopg, "connect", connect)
    with pytest.raises(RuntimeError, match="db down"):
        _run(call)
    assert "commit" not in conns[0].events
    assert conns[0].exit_exc is RuntimeError


def test_signatures_keep_bool_return():
    assert inspect.signature(db.claim).return_annotation is bool
    assert inspect.signature(db.complete).return_annotation is bool
    assert list(inspect.signature(db.claim).parameters) == ["job_id"]
    assert list(inspect.signature(db.complete).parameters) == ["job_id", "label", "score"]
