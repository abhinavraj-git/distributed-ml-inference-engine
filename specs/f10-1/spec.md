# f10-1 One PyTorch thread per worker, then batch messages

## Goal

Set one PyTorch thread per worker, then batch messages.

## Scope

### Torch threads

- Read `TORCH_THREADS` (roadmap value 1).
- Call `torch.set_num_threads` before the model runs (check PyTorch's docs).
- Log `torch threads: <n>`.
- Record CPU, cores, RAM and Docker's CPU count in `PROGRESS.md`.
- /build may run only these read-only commands to fill PROGRESS.md: sysctl -n hw.ncpu, sysctl -n hw.memsize, sysctl -n machdep.cpu.brand_string and docker info --format '{{.NCPU}} {{.MemTotal}}'; it must not run anything else.

### Batching

- `prefetch_count` = `MAX_BATCH_SIZE` (16).
- The deadline `MAX_BATCH_WAIT_MS` (50) starts when the first message of a batch arrives, measured with `time.monotonic()`.
- Process the batch when it is full or at the deadline, whichever comes first (pika's `channel.consume` `inactivity_timeout`; check the installed docs).
- Claim per message; ack and skip jobs already done.
- One `predict(texts)` call per batch.
- All results written in one transaction.
- Ack each message only after that commit.
- If the batch fails, each message goes through the retry/DLQ logic.
- `MAX_BATCH_SIZE=1` behaves like the old loop.
- Log each batch size.

## Out of scope

- Any file not listed under Files (test files added by /validate's test-writer, scripts/verify/f10-1.sh, specs/f10-1/ and PROGRESS.md are expected).
- Editing `.env`.
- Running the acceptance commands during `/build`; they are run by `/validate` only.

## Files

- `worker/worker.py` — edit: startup and the consume loop.
- `worker/model.py` — edit only if threads must be set before loading, or if one pipeline call needs `batch_size` to process a whole batch at once (check the installed transformers docs).
- `worker/db.py` — edit: write a batch of results in one transaction.
- `PROGRESS.md` — machine details.
- `docker-compose.yml` — api `environment` only: pass `RATE_LIMIT_PER_MIN` through from the shell, so item 7 can raise it without editing `.env`.

## Acceptance criteria

Run by `/validate` only; `/build` must not run them.

1. `docker compose up -d --build --scale worker=3` succeeds.
2. `docker compose logs worker | grep -i 'torch threads'` shows `torch threads: 1` three times.
3. `docker info --format '{{.NCPU}}'` and `sysctl -n hw.ncpu` are recorded in `PROGRESS.md`.
4. `./scripts/smoke.sh` prints `20/20 done`.
5. `docker compose logs worker | grep -i 'batch size' | tail -5` shows sizes above 1 under the chaos load. Run this after item 6.
6. `node scripts/chaos.js; echo exit=$?` prints `exit=0`.
7. For the chaos run, `RATE_LIMIT_PER_MIN` is raised by setting it in the shell environment of the `docker compose` command, without editing `.env`.
