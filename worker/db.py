import os

import psycopg


def _connect():
    url = os.environ.get("DATABASE_URL")
    if not url:
        raise RuntimeError("DATABASE_URL is not set")
    return psycopg.connect(url)


def claim(job_id) -> bool:
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE jobs"
            " SET status = 'processing', attempts = attempts + 1, started_at = now()"
            " WHERE id = %s AND status IN ('queued', 'processing')"
            " RETURNING id",
            (job_id,),
        )
        changed = cur.fetchone() is not None
        conn.commit()
        return changed


def complete(job_id, label, score) -> bool:
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE jobs"
            " SET status = 'done', label = %s, score = %s, completed_at = now()"
            " WHERE id = %s AND status <> 'done'"
            " RETURNING id",
            (label, score, job_id),
        )
        changed = cur.fetchone() is not None
        conn.commit()
        return changed


def mark_failed(job_id, error) -> bool:
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE jobs"
            " SET status = 'failed', error = %s"
            " WHERE id = %s AND status <> 'done'"
            " RETURNING id",
            (error, job_id),
        )
        changed = cur.fetchone() is not None
        conn.commit()
        return changed
