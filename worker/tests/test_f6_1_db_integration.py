"""f6-1: integration tests for idempotent claim/complete against the real Postgres.

Each test inserts its own jobs rows and deletes them afterwards.
"""

import os
import uuid

import psycopg
import pytest

import db

API_KEY = "pytest-f6-1"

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


def _row(conn, jid):
    return conn.execute(
        "SELECT status::text, attempts, label, score, started_at, completed_at"
        " FROM jobs WHERE id = %s",
        (jid,),
    ).fetchone()


def test_complete_on_done_job_reports_no_change_and_keeps_row(conn, make_job):
    jid = make_job()
    assert db.claim(jid) is True
    assert db.complete(jid, "POSITIVE", 0.9876) is True
    before = _row(conn, jid)

    assert db.complete(jid, "X", 0.5) is False

    after = _row(conn, jid)
    assert after == before
    assert after[0] == "done"
    assert after[2] == "POSITIVE"
    assert after[2] != "X"
    assert after[5] is not None


def test_claim_on_done_job_reports_no_change(conn, make_job):
    jid = make_job()
    assert db.claim(jid) is True
    assert db.complete(jid, "POSITIVE", 0.9) is True
    before = _row(conn, jid)

    assert db.claim(jid) is False

    after = _row(conn, jid)
    assert after == before
    assert after[0] == "done" and after[1] == 1


def test_claim_on_failed_job_reports_no_change(conn, make_job):
    jid = make_job(status="failed")
    before = _row(conn, jid)
    assert db.claim(jid) is False
    assert _row(conn, jid) == before


def test_claim_on_processing_job_still_claims(conn, make_job):
    jid = make_job()
    assert db.claim(jid) is True
    assert db.claim(jid) is True
    assert _row(conn, jid)[:2] == ("processing", 2)


def test_claim_on_queued_job_claims_and_commits(conn, make_job):
    jid = make_job()
    assert db.claim(jid) is True
    status, attempts, _, _, started_at, _ = _row(conn, jid)
    assert (status, attempts) == ("processing", 1)
    assert started_at is not None


def test_complete_on_processing_job_writes_and_commits(conn, make_job):
    jid = make_job()
    assert db.claim(jid) is True
    assert db.complete(jid, "NEGATIVE", 0.25) is True
    status, _, label, score, _, completed_at = _row(conn, jid)
    assert (status, label) == ("done", "NEGATIVE")
    assert score == pytest.approx(0.25)
    assert completed_at is not None


def test_unknown_id_reports_no_change(conn):
    missing = str(uuid.uuid4())
    assert db.claim(missing) is False
    assert db.complete(missing, "POSITIVE", 0.5) is False
    assert conn.execute("SELECT count(*) FROM jobs WHERE id = %s", (missing,)).fetchone()[0] == 0


def test_no_leftover_rows(conn):
    # Runs last in this module: every row this module inserted has been deleted.
    n = conn.execute("SELECT count(*) FROM jobs WHERE api_key = %s", (API_KEY,)).fetchone()[0]
    assert n == 0
