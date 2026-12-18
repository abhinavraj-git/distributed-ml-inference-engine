"""f10-1: unit tests for db.complete_batch with psycopg.connect faked (no database)."""

import pytest

import db


class FakeCursor:
    def __init__(self, row):
        self.row = row

    def fetchone(self):
        return self.row


class FakeConn:
    def __init__(self, changed_ids, fail_on=None):
        self.changed_ids = changed_ids
        self.fail_on = fail_on
        self.calls = []
        self.commits = 0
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
        job_id = params[2]
        if job_id == self.fail_on:
            raise RuntimeError("bad row")
        return FakeCursor((job_id,) if job_id in self.changed_ids else None)

    def commit(self):
        assert self.entered and not self.exited
        self.commits += 1


@pytest.fixture
def fake(monkeypatch):
    state = {"conns": [], "changed": set(), "fail_on": None}

    def connect(url, *args, **kwargs):
        conn = FakeConn(state["changed"], state["fail_on"])
        state["conns"].append(conn)
        return conn

    monkeypatch.setenv("DATABASE_URL", "postgresql://u:p@h:5432/d")
    monkeypatch.setattr(db.psycopg, "connect", connect)
    return state


def _norm(sql):
    return " ".join(sql.split())


def _complete_sql(fake):
    db.complete("x", "L", 0.1)
    sql = fake["conns"].pop()
    return sql.calls[0][0]


@pytest.mark.parametrize("rows", [[], ()])
def test_empty_rows_returns_empty_set_without_connecting(monkeypatch, rows):
    def boom(*a, **k):
        raise AssertionError("connected for an empty batch")

    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setattr(db.psycopg, "connect", boom)
    result = db.complete_batch(rows)
    assert result == set()
    assert isinstance(result, set)


def test_one_connection_one_commit_one_update_per_row(fake):
    fake["changed"].update({"a", "b", "c"})
    rows = [("a", "POSITIVE", 0.9), ("b", "NEGATIVE", 0.8), ("c", "POSITIVE", 0.7)]
    assert db.complete_batch(rows) == {"a", "b", "c"}
    assert len(fake["conns"]) == 1
    conn = fake["conns"][0]
    assert conn.commits == 1
    assert conn.exited and conn.exit_exc is None
    assert [p for _, p in conn.calls] == [
        ("POSITIVE", 0.9, "a"),
        ("NEGATIVE", 0.8, "b"),
        ("POSITIVE", 0.7, "c"),
    ]


def test_sql_matches_complete(fake):
    complete_sql = _complete_sql(fake)
    fake["changed"].add("a")
    db.complete_batch([("a", "L", 0.5)])
    sql = fake["conns"][0].calls[0][0]
    assert _norm(sql) == _norm(complete_sql)
    assert _norm(sql) == (
        "UPDATE jobs SET status = 'done', label = %s, score = %s, completed_at = now()"
        " WHERE id = %s AND status <> 'done' RETURNING id"
    )


def test_returns_only_changed_ids(fake):
    fake["changed"].update({"a", "c"})
    assert db.complete_batch([("a", "L", 0.1), ("b", "L", 0.2), ("c", "L", 0.3)]) == {"a", "c"}


def test_values_not_interpolated(fake):
    evil = "x'; DROP TABLE jobs; --"
    db.complete_batch([("a", evil, 0.1)])
    sql, params = fake["conns"][0].calls[0]
    assert evil not in sql
    assert params == (evil, 0.1, "a")


def test_error_mid_batch_never_commits(fake):
    fake["changed"].update({"a", "b"})
    fake["fail_on"] = "b"
    with pytest.raises(RuntimeError):
        db.complete_batch([("a", "L", 0.1), ("b", "L", 0.2), ("c", "L", 0.3)])
    conn = fake["conns"][0]
    assert conn.commits == 0
    assert conn.exit_exc is RuntimeError


def test_missing_database_url_raises(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    with pytest.raises(RuntimeError):
        db.complete_batch([("a", "L", 0.1)])
