"""f6-2: unit tests for db.mark_failed with psycopg.connect faked (no database)."""

import pytest

import db


class FakeCursor:
    def __init__(self, rowcount):
        self.rowcount = rowcount

    def fetchone(self):
        return ("id",) if self.rowcount == 1 else None


class FakeConn:
    def __init__(self, rowcount, log):
        self.rowcount = rowcount
        self.log = log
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
        self.log.append(("execute", query, params))
        return FakeCursor(self.rowcount)

    def commit(self):
        self.log.append(("commit",))


@pytest.fixture
def fake(monkeypatch):
    state = {"conns": [], "rowcount": 1, "log": []}

    def connect(url, *args, **kwargs):
        conn = FakeConn(state["rowcount"], state["log"])
        state["conns"].append(conn)
        return conn

    monkeypatch.setenv("DATABASE_URL", "postgresql://u:p@h:5432/d")
    monkeypatch.setattr(db.psycopg, "connect", connect)
    return state


def _norm(sql):
    return " ".join(sql.split())


def _only_execute(state):
    assert len(state["conns"]) == 1
    conn = state["conns"][0]
    assert conn.exited and conn.exit_exc is None
    execs = [e for e in state["log"] if e[0] == "execute"]
    assert len(execs) == 1
    return execs[0][1], execs[0][2]


def test_mark_failed_sql_and_params(fake):
    assert db.mark_failed("job-9", "RuntimeError: injected failure") is True
    sql, params = _only_execute(fake)
    n = _norm(sql)
    assert n.upper().startswith("UPDATE JOBS")
    assert n.upper().count("UPDATE") == 1
    assert "status = 'failed'" in n
    assert "error = %s" in n
    assert "WHERE id = %s AND status <> 'done'" in n
    assert n.endswith("RETURNING id")
    assert sql.count("%s") == 2
    assert tuple(params) == ("RuntimeError: injected failure", "job-9")


def test_mark_failed_sets_only_status_and_error(fake):
    db.mark_failed("j", "e")
    sql, _ = _only_execute(fake)
    set_clause = _norm(sql).split(" SET ", 1)[1].split(" WHERE ", 1)[0]
    cols = sorted(part.split("=")[0].strip() for part in set_clause.split(","))
    assert cols == ["error", "status"]
    for banned in ("completed_at", "completedAt", "attempts", "label", "score", "started_at"):
        assert banned not in set_clause


def test_mark_failed_commits_after_execute(fake):
    db.mark_failed("j", "e")
    assert [e[0] for e in fake["log"]] == ["execute", "commit"]


@pytest.mark.parametrize("rowcount,expected", [(1, True), (0, False)])
def test_mark_failed_returns_whether_row_changed(fake, rowcount, expected):
    fake["rowcount"] = rowcount
    assert db.mark_failed("j", "e") is expected


def test_mark_failed_values_not_interpolated(fake):
    db.mark_failed("id-'x", "Err: it's'; DROP TABLE jobs")
    sql, _ = _only_execute(fake)
    assert "id-'x" not in sql and "DROP" not in sql


@pytest.mark.parametrize("value", [None, ""])
def test_mark_failed_missing_database_url_raises(monkeypatch, value):
    called = []
    monkeypatch.setattr(db.psycopg, "connect", lambda *a, **k: called.append(1))
    if value is None:
        monkeypatch.delenv("DATABASE_URL", raising=False)
    else:
        monkeypatch.setenv("DATABASE_URL", value)
    with pytest.raises(RuntimeError, match="DATABASE_URL is not set"):
        db.mark_failed("j", "e")
    assert called == []
