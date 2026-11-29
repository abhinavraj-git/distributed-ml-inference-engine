# f2-3 review

Scope reviewed: working tree vs `main` (the changes are uncommitted, so `git diff main...HEAD` is empty). Files: `api/src/queue/publisher.js`, `api/tests/publisher.test.js`, `api/package.json`, `api/package-lock.json`, `PROGRESS.md`, deletion of `api/src/queue/.gitkeep`.

Approved extras: `api/package.json` `"overrides": { "effect": "^3.22.1" }` (GHSA-7589-6fvf-x4pw). The lockfile moves `effect` 3.20.0 -> 3.22.5 as a devOptional transitive. The `.gitkeep` removal is task 10. Both are fine.

Checked against the installed amqplib 2.4.2 source:
- `node_modules/amqplib/lib/channel.js:37-46`: on channel `close`, every pending confirm callback is called with `Error('channel closed')`, so `publish` rejects when the channel closes. This matches the design.
- `lib/channel.js:31-35`: a nack calls the callback with `Error('message nacked')`, so `publish` rejects.
- `lib/channel.js:131-134`: after close, `invalidateSend` makes `sendToQueue` throw synchronously, and the try/catch at `publisher.js:103-112` handles it.
- `channel_api.js:7-11` / `lib/recovery.js:37-41`: auto-recovery is off unless asked for, so the module-level `null` handling in the close listeners is correct.

CLAUDE.md hard rules: rules 1, 3 and 4 do not apply to this module (there is no schema, no consumer and no ack). Rule 2 ("write the job before publishing") is the caller's job in f3-1. `publish` does not write to the DB, which is correct.

## MUST-FIX

None.

## SHOULD / NIT

- `api/src/queue/publisher.js:25-27`: the warn on the final attempt leaves out `delayMs`, while the design lists `{ attempt, maxAttempts, delayMs, code }`. Leaving it out makes sense because no delay follows. Either note this in the design or log `delayMs: 0` so the log shape stays the same.
- `api/src/queue/publisher.js:50-55`: calling `init()` twice without `close()` overwrites `connection`/`channel` and leaks the first connection. The design does not cover this. Consider a guard (`if (channel) return;`, or throw), or call `close()` first.
- `api/src/queue/publisher.js:56`: the connection `'error'` listener only logs. The design says the error/close listeners set both to `null`. In practice amqplib always emits `'close'` after `'error'`, and the close listener (`:57-63`) does the reset, so this is not a real defect. Same for the channel at `:69`.
- `api/src/queue/publisher.js:104-109`: the boolean that `sendToQueue` returns (write-buffer backpressure) is ignored. Under f3-1 load that is acceptable, because each publish waits for its confirm anyway. A `drain` wait is a possible later step. Out of scope here.
- `api/src/queue/publisher.js:37`: the message comes from a template literal (`${MAX_ATTEMPTS}`) instead of the literal string in the design. The text is the same and no URL is included. OK.
- `api/tests/publisher.test.js:11-13`: the queue and exchange names are copied from `publisher.js` because the module exports only `{ init, publish, close }`, as the design requires. This duplication is acceptable. Keep the two in sync.
- `api/tests/publisher.test.js:174-184`: the `messageCount === 0` check depends on the previous test acking its message (`:167`). That makes the test order-dependent. A `purgeQueue` at the start of this test would make it independent.
- `api/tests/publisher.test.js`: this file is not listed under "Files" in `spec.md`, but the design's Tests section expects it. Consider adding it to the spec's file list for traceability.

## Follow-up (after review)

- Fixed: init() returns early if a channel is already open, so a second call opens no second connection (publisher.js).
- Fixed: the "publish() after close() rejects" test purges inference.jobs at its start, so it no longer depends on test order (publisher.test.js).
- Fixed outside the review: api/package.json overrides effect to ^3.22.1 (GHSA-7589-6fvf-x4pw); npm audit --omit=dev reports 0 vulnerabilities.
- Kept as is: no delayMs on the final attempt (no delay follows); error listeners only log (amqplib always emits close after error, and close resets state); sendToQueue's return value is ignored (each publish waits for its confirm; backpressure is later work); names duplicated in the test; test file not in the spec's Files list.
- Tests after fixes: 34/34 pass with .env loaded; 22 pass, 12 skipped without RABBITMQ_URL and DATABASE_URL.
