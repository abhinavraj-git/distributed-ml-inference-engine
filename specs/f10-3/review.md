# f10-3 Review

Scope: working tree versus `main` (`README.md`, `PROGRESS.md`, `scripts/verify/f10-3.sh`). Checked against `specs/f10-3/spec.md`, `specs/f10-3/design.md`, `CLAUDE.md`, `bench/results.csv`, `specs/f8-3/review.md:29` and the code (`api/src/**`, `worker/*.py`, `docker-compose.yml`, `deploy/*`, `.github/workflows/deploy.yml`, `.env.example`). `scripts/verify/f10-3.sh` runs ALL PASS.

What checks out:
- Section order matches the spec.
- There are exactly six `###` decisions, each with What, Why, Cost and File, and every cited file exists.
- The accepted trade-off paragraph is present.
- Benchmark rows A to G match the CSV, rounded half up as the design says.
- The chaos values match `specs/f8-3/review.md:29`.
- No key appears, and there is no demo or video link.
- Rollback is byte-identical to `main`.
- Arrows 1 to 7 and 10 to 14 match the code.

## MUST-FIX

- `README.md:130`: says the claim and the result write are both guarded by `WHERE status <> 'done'`. That is only true of the result write (`worker/db.py:32`, `:51`). The claim is guarded by `WHERE ... status IN ('queued', 'processing')` (`worker/db.py:18`). Name each guard correctly.
- `README.md:63`: "The Sweeper republishes it after 30 s." This is wrong. The job must be older than 30 s, and the Sweeper runs every 30 s (`api/src/jobs/sweeper.js:4-5`), so the wait is 30 to about 60 s. `design.md:76` says "up to about 60 s", and `README.md:111` gets it right. Make line 63 match.
- `README.md:66-75`: "The saved run ... printed:" followed by a code block presented as verbatim output. `specs/f8-3/review.md:29` is a one-line prose summary, not saved output. The block was rebuilt in the `console.log` format of `scripts/chaos.js:224-228`. `exit=0` is not printed by `chaos.js` at all; it is the process exit code. Either say the values were recorded in `specs/f8-3/review.md:29` and list them without claiming they are printed output, or drop the verbatim framing. (Spec: no claim without evidence.)

## NICE-TO-HAVE

- `README.md:77`: "the 22 extra attempts are consistent with jobs claimed again after a worker was killed" is an inference. Nothing in the saved run breaks the 22 down. `claim()` also adds 1 on a retry after a whole-batch failure (`worker/worker.py:284-287`). Either cut it to "22 extra attempts", or say plainly that the cause was not measured.
- `README.md:61`: "RabbitMQ redelivers the message to another worker." The broker redelivers to any consumer. On the VM, with one worker (`--scale worker=1`), that is the restarted same worker. Say "redelivers the message".
- `README.md:41`: arrow 8 goes Worker -> PostgreSQL, but its label ends "then ack", and the ack goes to RabbitMQ. Split it into a separate worker -> mq ack arrow, or drop "then ack" from this edge.
- `README.md:42`, `:54`: the DLQ is reached only "after MAX_ATTEMPTS", but malformed messages are also nacked with `requeue=False` (`worker/worker.py:213-216`), as `design.md:37` notes. Add one clause.
- `README.md:21`: the subgraph is labeled `docker-compose.prod.yml`, but the repo path is `deploy/docker-compose.prod.yml`. On the VM the file is at `~/app/docker-compose.prod.yml`. Say which one, or use the repo path.
- `README.md:145`: "several workers on one machine do not fight over the same cores" is stated as fact, but no benchmark isolates thread contention. State it as the intent ("so that several workers ... do not oversubscribe the cores").
- `README.md:187-190`: on a cold start, `smoke.sh` (60 s deadline) can run before the 3 workers finish loading the model. That gives a misleading `N/20 done`. Add one line: wait for `worker ready` in `docker compose logs worker`.
- `scripts/verify/f10-3.sh:10-17`: the `CLAUDE.md` helpers (`q`, `post`, `hcode`, `jid`, `API`, `B`) are defined but never used, and the comment admits it. This is dead code in a static script.
- `scripts/verify/f10-3.sh:49-67`: checks only that each `###` has some text within 2 lines. It does not check that each decision has `What:`, `Why:`, `Cost:` and `File:` lines (`design.md:118`). Add a per-decision check for the four labels.
- `scripts/verify/f10-3.sh:157-158`: `grep -m1 'done [0-9]*/[0-9]*'` takes the first match anywhere in `specs/f8-3/review.md`, not line 29 specifically. A future edit above line 29 could silently change the source. Anchor on "Manual acceptance run".
- `scripts/verify/f10-3.sh`: has no static check for the claims about the code (for example, the guard SQL in `README.md:130` or the Sweeper timing in `README.md:63`). That is why the MUST-FIX items above pass. Consider grepping `worker/db.py` and `api/src/jobs/sweeper.js` for the cited values.
