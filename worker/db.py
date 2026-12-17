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
            " WHERE id = %s",
            (job_id,),
        )
        return cur.rowcount == 1


def complete(job_id, label, score) -> bool:
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE jobs"
            " SET status = 'done', label = %s, score = %s, completed_at = now()"
            " WHERE id = %s",
            (label, score, job_id),
        )
        return cur.rowcount == 1
