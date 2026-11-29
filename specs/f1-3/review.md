# f1-3 Review

Scope reviewed: `specs/f1-3/*`, `scripts/verify/f1-3.sh`, the `PROGRESS.md` change, and the out-of-repo artifacts the design names (`~/scratch/rabbit-tutorials/{package.json,send.js,receive.js,new_task.js,worker.js}`, `~/venvs/ie-model`). Nothing is committed on `feature/f1-3`, so `git diff main...HEAD` is empty. All files were reviewed from the working tree.

What matches the design: all four files use `amqp.connect(process.env.RABBITMQ_URL)` and contain no hard-coded credentials. `receive.js` uses `noAck: false` with `channel.ack(msg)` after the log. `worker.js` keeps `prefetch(1)`, manual ack and the one-second-per-dot `setTimeout`. `new_task.js` keeps `persistent: true`. No file uses `nack`, `reject` or `requeue`, so hard rule 4 holds. `amqplib` is in `package.json`. No app file in the repo changed. The work stays inside SCOPE.md and the CLAUDE.md locked stack.

## MUST-FIX

- `specs/f1-3/design.md:18`: the design says the tutorial files are verbatim copies of the `amqplib/callback_api` code and gives the connect change as `amqp.connect(process.env.RABBITMQ_URL, …)` (callback form). The built files (`~/scratch/rabbit-tutorials/send.js:3,5-6`, `receive.js:3,5-6`, `new_task.js:3,5-6`, `worker.js:3,5-6`) use the promise API (`require('amqplib')`, `async main()`, `await amqp.connect(...)`) instead. They also declare every queue with `arguments: { 'x-queue-type': 'quorum' }` (`send.js:12-15`, `receive.js:11-14`, `new_task.js:12-15`, `worker.js:11-14`), and the design never mentions this. This probably reflects the current official tutorial, which the spec says to follow, but the build does not match the design. Update `design.md:18-21` to describe the promise-API and quorum-queue code that was actually copied. Otherwise, rebuild the files to match the design.
- `specs/f1-3/design.md:36,38`: the error-handling notes assume the callback code. With `async main()` and no `.catch`, a broker-down failure is an unhandled promise rejection, not a thrown callback error. Node 24 still exits non-zero, but the design should say so. The quorum arguments also mean a pre-existing classic `hello` queue (not only `task_queue`) fails with `PRECONDITION_FAILED`. Update both lines to match the built code.

## NICE-TO-HAVE

- `specs/f1-3/design.md:14`: the design says no repo file changes apart from `specs/f1-3/*`, but `PROGRESS.md` and `scripts/verify/f1-3.sh` also change. The verify script allows for this (`scripts/verify/f1-3.sh:40`). Record these workflow files in the design so the two agree.
- `specs/f1-3/design.md:30,49`: the design makes the Hello World run, the alternation check and the kill test manual user checks. `scripts/verify/f1-3.sh:108-180` automates all three by starting long-running consumers. That is fine for a verify script, but the design's Verification section should mention it.
- `scripts/verify/f1-3.sh:7`: `REPO` is assigned but never used.
- `scripts/verify/f1-3.sh:10-15`: `API`, `CT`, `H`, `B`, `q`, `post`, `hcode` and `jid` are copied from CLAUDE.md but never used. They are dead code here, as they were in f1-2.
- `scripts/verify/f1-3.sh:49`: the model check sends stderr to `/dev/null`. If the HF download or the import fails, the only output is "did not return exactly 2 results" and the cause is lost. Capture stderr to `$TMP` and print it on failure.
- `scripts/verify/f1-3.sh:128,131`: if a worker fails to start, the script records a FAIL but still runs AC3 and AC4. This adds misleading follow-on failures. Skip the AC3/AC4 block when either worker did not start.
- `scripts/verify/f1-3.sh:148`: AC3 requires the exact split `135`/`24`. Each task takes 1 s and each `new_task.js` run takes about 0.5 s plus connect time, so a slow host can shift the dispatch order even though round-robin is working. A looser check (each worker gets 2 or 3 tasks, and no worker gets two adjacent tasks) would be less flaky.
- `scripts/verify/f1-3.sh:156-157`: the script polls `w1.log` for the full 5 s before it checks `w2.log`. If worker 2 picked up the task, the kill lands about 6 s into the 10 s task, which leaves little margin. Poll both logs in one loop.
- `scripts/verify/f1-3.sh:164`: `[ ... ] && A || B` is the SC2015 pattern. It works here only because the assignment cannot fail. Use `if/else`.
- `scripts/verify/f1-3.sh:165`: the "victim finished before being stopped" check has no matching `pass` branch, unlike every other check. This is inconsistent output.
- `scripts/verify/f1-3.sh:81`: `grep -qE 'nack|reject'` matches any substring (for example a comment containing "rejected"). Use `\.(nack|reject)\(` to match only real calls.
- `PROGRESS.md:5`: f1-3 is ticked as done before review and before commit. Tick it after the review passes and the work is merged.
