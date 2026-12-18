"""f10-1: integration tests for db.complete_batch against the real Postgres.

Each test inserts its own jobs rows and deletes them afterwards.
"""

import os
import uuid

import psycopg
import pytest

import db

API_KEY = "pytest-f10-1"

pytestmark = pytest.mark.skipif(
    not os.environ.get("DATABASE_URL"),
    reason="DATABASE_URL is not set; skipping database integration tests",
)


@pytest.fixture
def conn():
    with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True) as c:
        yield c


@pytest.fixture
def make_job(conn):
    ids = []

    def _make(status="queued"):
        jid = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO jobs (id, text, api_key, status) VALUES (%s, %s, %s, %s::\"JobStatus\")",
            (jid, "Delivery was fast and the product works great", API_KEY, status),
        )
        ids.append(jid)
        return jid

    yield _make
    for jid in ids:
        conn.execute("DELETE FROM jobs WHERE id = %s", (jid,))
    conn.execute("DELETE FROM jobs WHERE api_key = %s", (API_KEY,))


def _row(conn, jid):
    return conn.execute(
        "SELECT status::text, label, score, completed_at FROM jobs WHERE id = %s",
        (jid,),
    ).fetchone()


def test_complete_batch_writes_every_row(conn, make_job):
    ids = [make_job() for _ in range(3)]
    for jid in ids:
        assert db.claim(jid) is True
    rows = [(ids[0], "POSITIVE", 0.91), (ids[1], "NEGATIVE", 0.82), (ids[2], "POSITIVE", 0.73)]

    assert db.complete_batch(rows) == set(ids)

    for jid, label, score in rows:
        status, got_label, got_score, completed_at = _row(conn, jid)
        assert status == "done"
        assert got_label == label
        assert got_score == pytest.approx(score)
        assert completed_at is not None


def test_complete_batch_shares_one_transaction_timestamp(conn, make_job):
    ids = [make_job() for _ in range(3)]
    for jid in ids:
        db.claim(jid)
    db.complete_batch([(j, "POSITIVE", 0.9) for j in ids])
    stamps = {_row(conn, j)[3] for j in ids}
    # now() is the transaction start time: one transaction -> one timestamp.
    assert len(stamps) == 1


def test_complete_batch_skips_done_and_keeps_its_row(conn, make_job):
    done_id, new_id = make_job(), make_job()
    db.claim(done_id)
    assert db.complete(done_id, "POSITIVE", 0.99) is True
    before = _row(conn, done_id)
    db.claim(new_id)

    assert db.complete_batch([(done_id, "NEGATIVE", 0.1), (new_id, "POSITIVE", 0.5)]) == {new_id}
    assert _row(conn, done_id) == before
    assert _row(conn, new_id)[0] == "done"


def test_complete_batch_missing_id_not_returned(conn, make_job):
    jid = make_job()
    db.claim(jid)
    missing = str(uuid.uuid4())
    assert db.complete_batch([(missing, "POSITIVE", 0.5), (jid, "POSITIVE", 0.5)]) == {jid}
    assert conn.execute("SELECT count(*) FROM jobs WHERE id = %s", (missing,)).fetchone()[0] == 0


def test_complete_batch_twice_is_harmless(conn, make_job):
    ids = [make_job() for _ in range(2)]
    for jid in ids:
        db.claim(jid)
    rows = [(j, "POSITIVE", 0.5) for j in ids]
    assert db.complete_batch(rows) == set(ids)
    after_first = [_row(conn, j) for j in ids]
    assert db.complete_batch([(j, "NEGATIVE", 0.1) for j in ids]) == set()
    assert [_row(conn, j) for j in ids] == after_first


def test_complete_batch_is_atomic_on_error(conn, make_job):
    good = make_job()
    db.claim(good)
    with pytest.raises(psycopg.Error):
        db.complete_batch([(good, "POSITIVE", 0.5), ("not-a-uuid", "POSITIVE", 0.5)])
    status, label, score, completed_at = _row(conn, good)
    assert status == "processing"
    assert label is None and score is None and completed_at is None


def test_complete_batch_empty(conn):
    assert db.complete_batch([]) == set()
