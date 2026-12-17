"""Unit tests for worker/db.py with psycopg.connect faked (no database)."""

import re

import pytest

import db


class FakeCursor:
    def __init__(self, rowcount):
        self.rowcount = rowcount

    def fetchone(self):
        return ("id",) if self.rowcount == 1 else None


class FakeConn:
    def __init__(self, rowcount):
        self.rowcount = rowcount
        self.calls = []
        self.entered = False
        self.exited = False
        self.exit_exc = "unset"

    def __enter__(self):
        self.entered = True
        return self

    def __exit__(self, exc_type, exc, tb):
        self.exited = True
        self.exit_exc = exc_type
        return False

    def execute(self, query, params=None):
        assert self.entered and not self.exited, "execute called outside `with`"
        self.calls.append((query, params))
        return FakeCursor(self.rowcount)

    def commit(self):
        pass


@pytest.fixture
def fake(monkeypatch):
    state = {"urls": [], "conns": [], "rowcount": 1}

    def connect(url, *args, **kwargs):
        state["urls"].append(url)
        conn = FakeConn(state["rowcount"])
        state["conns"].append(conn)
        return conn

    monkeypatch.setenv("DATABASE_URL", "postgresql://u:p@h:5432/d")
    monkeypatch.setattr(db.psycopg, "connect", connect)
    return state


def _single_call(state):
    assert len(state["conns"]) == 1
    conn = state["conns"][0]
    assert conn.exited and conn.exit_exc is None
    assert len(conn.calls) == 1
    return conn.calls[0]


def _norm(sql):
    return " ".join(sql.split())


def _common_sql_checks(sql):
    upper = sql.upper()
    assert upper.count("UPDATE") == 1
    assert upper.lstrip().startswith("UPDATE JOBS")
    for banned in ("SELECT", "CREATE", "INSERT", "DELETE"):
        assert banned not in upper
    assert not re.search(r"[a-z]+[A-Z][a-zA-Z]*", sql.replace("UPDATE", "")), "camelCase identifier in SQL"
    assert "startedAt" not in sql and "completedAt" not in sql
    assert "{" not in sql and "%(" not in sql
    assert re.findall(r"%\w", sql) == ["%s"] * sql.count("%")
    assert "WHERE id = %s AND status" in _norm(sql)
    assert _norm(sql).endswith("RETURNING id")


def test_connect_uses_database_url(fake):
    db.claim("abc")
    assert fake["urls"] == ["postgresql://u:p@h:5432/d"]


@pytest.mark.parametrize("value", [None, ""])
def test_missing_database_url_raises(monkeypatch, value):
    called = []
    monkeypatch.setattr(db.psycopg, "connect", lambda *a, **k: called.append(1))
    if value is None:
        monkeypatch.delenv("DATABASE_URL", raising=False)
    else:
        monkeypatch.setenv("DATABASE_URL", value)
    with pytest.raises(RuntimeError, match="DATABASE_URL is not set"):
        db.claim("abc")
    with pytest.raises(RuntimeError, match="DATABASE_URL is not set"):
        db.complete("abc", "POSITIVE", 0.9)
    assert called == []


def test_claim_sql_and_params(fake):
    assert db.claim("job-1") is True
    sql, params = _single_call(fake)
    _common_sql_checks(sql)
    n = _norm(sql)
    assert "status = 'processing'" in n
    assert "attempts = attempts + 1" in n
    assert "started_at = now()" in n
    assert sql.count("%s") == 1
    assert tuple(params) == ("job-1",)


def test_complete_sql_and_params(fake):
    assert db.complete("job-2", "NEGATIVE", 0.75) is True
    sql, params = _single_call(fake)
    _common_sql_checks(sql)
    n = _norm(sql)
    assert "status = 'done'" in n
    assert "label = %s" in n
    assert "score = %s" in n
    assert "completed_at = now()" in n
    assert sql.count("%s") == 3
    assert n.index("label = %s") < n.index("score = %s") < n.index("WHERE id = %s")
    assert tuple(params) == ("NEGATIVE", 0.75, "job-2")


def test_values_not_interpolated_into_sql(fake):
    db.complete("id-'x", "lab'el", 0.5)
    sql, _ = _single_call(fake)
    assert "id-'x" not in sql and "lab'el" not in sql and "0.5" not in sql


@pytest.mark.parametrize("rowcount,expected", [(1, True), (0, False)])
@pytest.mark.parametrize("call", ["claim", "complete"])
def test_rowcount_to_bool(fake, rowcount, expected, call):
    fake["rowcount"] = rowcount
    if call == "claim":
        result = db.claim("j")
    else:
        result = db.complete("j", "POSITIVE", 0.9)
    assert result is expected


def test_no_connection_at_import(monkeypatch):
    import importlib

    import psycopg

    calls = []
    monkeypatch.setattr(psycopg, "connect", lambda *a, **k: calls.append(1))
    importlib.reload(db)
    assert calls == []
