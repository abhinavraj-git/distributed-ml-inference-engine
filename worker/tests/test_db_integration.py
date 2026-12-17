"""Integration tests for worker/db.py against the real Postgres (DATABASE_URL).

Each test inserts its own jobs row and deletes it afterwards.
"""

import os
import uuid

import psycopg
import pytest

import db

API_KEY = "pytest-f4-2"

pytestmark = pytest.mark.skipif(
    not os.environ.get("DATABASE_URL"),
    reason="DATABASE_URL is not set; skipping database integration tests",
)


@pytest.fixture
def conn():
    with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True) as c:
        yield c


@pytest.fixture
def job_id(conn):
    jid = str(uuid.uuid4())
    conn.execute(
        "INSERT INTO jobs (id, text, api_key) VALUES (%s, %s, %s)",
        (jid, "Delivery was fast and the product works great", API_KEY),
    )
    yield jid
    conn.execute("DELETE FROM jobs WHERE id = %s", (jid,))


def _row(conn, jid):
    return conn.execute(
        "SELECT status::text, attempts, started_at IS NOT NULL, label, score,"
        " completed_at IS NOT NULL FROM jobs WHERE id = %s",
        (jid,),
    ).fetchone()


def test_fresh_row_is_queued(conn, job_id):
    assert _row(conn, job_id) == ("queued", 0, False, None, None, False)


def test_claim_sets_processing_and_commits(conn, job_id):
    assert db.claim(job_id) is True
    # Read on a separate connection: proves the change was committed.
    assert _row(conn, job_id) == ("processing", 1, True, None, None, False)


def test_claim_twice_increments_attempts(conn, job_id):
    assert db.claim(job_id) is True
    assert db.claim(job_id) is True
    assert _row(conn, job_id)[:2] == ("processing", 2)


def test_complete_after_claim(conn, job_id):
    assert db.claim(job_id) is True
    assert db.complete(job_id, "POSITIVE", 0.9876) is True
    status, attempts, started, label, score, completed = _row(conn, job_id)
    assert status == "done"
    assert attempts == 1
    assert started is True
    assert label == "POSITIVE"
    assert score == pytest.approx(0.9876)
    assert completed is True


def test_unknown_id_reports_no_change(conn):
    missing = str(uuid.uuid4())
    assert db.claim(missing) is False
    assert db.complete(missing, "POSITIVE", 0.5) is False
    assert conn.execute("SELECT count(*) FROM jobs WHERE id = %s", (missing,)).fetchone()[0] == 0
