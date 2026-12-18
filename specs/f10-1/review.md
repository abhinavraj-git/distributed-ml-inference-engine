# f10-1 Review

Scope reviewed: `git diff main...HEAD` (empty, nothing committed) plus the uncommitted working tree: `docker-compose.yml`, `worker/worker.py`, `worker/db.py`, `worker/model.py`, `PROGRESS.md`, and the updated and new tests under `worker/tests/`. Checked against `specs/f10-1/spec.md`, `specs/f10-1/design.md`, `CLAUDE.md` and `SCOPE.md`.

CLAUDE.md hard rules: all four pass.
- Rule 1: no schema change.
- Rule 2: no publish path changed.
- Rule 3: no ack happens before the commit. Batch acks run only after `db.complete_batch` commits (`worker/worker.py:281-286`). Duplicate and retry acks follow their own commits.
- Rule 4: no `requeue=True` anywhere.

## MUST-FIX

1. `docker-compose.yml:59-62`: this file is not in the spec's Files list, so changing it breaks `spec.md:32` ("Any file not listed under Files" is out of scope). It also contradicts `design.md:93` ("the compose file is unchanged"). The change itself is needed: `environment:` overrides `env_file:`, so without it a shell `RATE_LIMIT_PER_MIN` never reaches the api container and AC7 cannot pass. But the spec and design must record it:
   - Add `docker-compose.yml` (api `environment` only) to `spec.md` Files.
   - Fix `design.md:93` and `design.md:99` to describe the `RATE_LIMIT_PER_MIN: ${RATE_LIMIT_PER_MIN...}` passthrough. Without that note, the next reader will think the shell override works through `.env` alone.

## SHOULD-FIX

1. `docker-compose.yml:62`: the default `${RATE_LIMIT_PER_MIN:-60}` hides a missing setting. Today, if `.env` lacks the key, `api/src/config.js:38-40` fails fast. With this default, the api starts quietly at 60. It also differs from `deploy/docker-compose.prod.yml:11`, which uses `:?RATE_LIMIT_PER_MIN must be set in .env`. Use the same `:?` form here.
2. `worker/worker.py:116`: if the broker cancels the consumer (queue deleted, node failover), `consume()` ends its loop (pika `blocking_connection.py:2140-2143`). `next()` then raises a bare `StopIteration` up through `collect_batch` and `main`, and the worker dies with a confusing traceback. The old `start_consuming` path returned normally and logged `consumer stopped without a signal`. Catch `StopIteration` in `next_message` or `collect_batch`, log a warning and leave the loop. No test covers this case.
3. `worker/worker.py:320-321`: the `else` branch (`consumer stopped without a signal`) can no longer run, because `while not _stopping` (line 309) only exits when `_stopping` is set. Either remove it, or make it reachable through the `StopIteration` fix above.
4. `worker/worker.py:33-34, 304-305`: `_conn` and `_ch` are now only written and never read, because `_on_signal` no longer uses them. Remove them, along with the tests that assert them (`worker/tests/test_f8_2_worker_unit.py` `assert worker._conn is conn` / `worker._ch is ch`).
5. `worker/worker.py:268-279`: one input that makes `predict` raise (a real poison message, not `__FAIL__`) costs every co-batched job an attempt. All of them are republished together, so they tend to land in the same batch again, and after `MAX_ATTEMPTS` healthy jobs go to the DLQ. This undercuts the stated intent at `design.md:84` ("other jobs don't use up their attempts"). The spec allows it ("each message goes through the retry/DLQ logic"). Still, consider a fallback on batch failure: run each claimed message through `predict([text])` and `complete` separately, and send only the ones that fail to `handle_failure`.
6. `worker/worker.py:247, 269, 273, 277, 281`: `claimed` is a list of 5-tuples read by index (`c[3]`, `c[4]`) and by positional unpacking with `_` placeholders. Use a small `NamedTuple` (for example `Claimed(method, properties, body, job_id, text)`) so the fields have names.
7. `worker/worker.py:240-263` vs `211-221`: the parse, claim and `duplicate_skipped` ack sequence is written twice, once in `handle_message` and once in the batch loop. Extract a `claim_or_skip(ch, method, job_id) -> bool` helper used by both.
8. `worker/db.py:48-54` vs `29-35`: the guarded `UPDATE ... SET status = 'done' ... WHERE id = %s AND status <> 'done' RETURNING id` SQL is now copied in two places. Move it into a module constant (for example `_COMPLETE_SQL`) so the two writers cannot drift apart. `test_f10_1_db_unit.py::test_sql_matches_complete` catches drift only after the fact.
9. `worker/worker.py:130`: `max(0, remaining)` does nothing, because line 128 already breaks when `remaining <= 0`. Drop the `max`, or drop the early break and rely on the `max`.
10. `worker/worker.py:43-44`: the comment says the current batch "finishes, commits and acks before consuming stops". A signal that arrives during `collect_batch` can still leave up to `MAX_BATCH_SIZE - 1` prefetched messages unacked. The broker redelivers them on close, which is correct. Change the comment so it does not suggest every delivered message gets acked.

## Follow-up (after review)

- MUST-FIX 1: applied (spec and design updated).
- SHOULD-FIX 1, 2, 3 and 10: applied.
- SHOULD-FIX 5: kept as an accepted trade-off (a failing batch costs each co-batched job one attempt).
- SHOULD-FIX 4, 6, 7, 8 and 9: kept (cleanups, no behaviour change).
- Re-check after the fixes: worker pytest 233 passed, 20 skipped; ruff clean; workers recreated; scripts/verify/f10-1.sh ALL PASSED (torch threads: 1 x3, chaos exit=0, largest batch 16). The earlier FAIL (11 log lines instead of 3) came from stale logs: chaos restarts workers inside the same containers, so recreate the workers before re-running the script.
