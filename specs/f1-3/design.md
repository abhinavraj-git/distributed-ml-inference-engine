# f1-3 Design: model run and RabbitMQ warm-up

## Context
Spec `specs/f1-3/spec.md`: everything lives outside the repo. There are two things to set up. The first is a Python 3.11 venv that runs the DistilBERT SST-2 sentiment pipeline once. The second is a scratch Node project with the official RabbitMQ JavaScript "Hello World" and "Work Queues" tutorials, pointed at the f1-2 `rabbitmq` container. Constraints: manual acks only, never auto-ack, and the model is loaded once per run. Facts found: `/opt/homebrew/bin/python3.11` exists, Node is v24.11.0, and `.env` has `RABBITMQ_URL=amqp://app:change-me@localhost:5672`. Neither `~/venvs` nor `~/scratch` exists yet.

## Modules
| Location | Contents |
|---|---|
| `~/venvs/ie-model` | venv made with `/opt/homebrew/bin/python3.11 -m venv`. `torch` is installed with the exact command from pytorch.org/get-started/locally (Stable, Mac, Pip, Python), which is fetched and read at build time. `transformers` comes from PyPI. |
| `~/scratch/rabbit-tutorials/package.json` | from `npm init -y`, plus `amqplib` from `npm install amqplib` |
| `~/scratch/rabbit-tutorials/send.js`, `receive.js` | "Hello World" tutorial (rabbitmq.com/tutorials/tutorial-one-javascript), fetched and copied as shown |
| `~/scratch/rabbit-tutorials/new_task.js`, `worker.js` | "Work Queues" tutorial (rabbitmq.com/tutorials/tutorial-two-javascript), fetched and copied as shown |

No file in the repo changes, apart from `specs/f1-3/*`.

## Functions
- **Model check:** a single inline `python - <<'EOF'` run with the venv's interpreter. It calls `pipeline("sentiment-analysis", model="distilbert/distilbert-base-uncased-finetuned-sst-2-english")` once, then makes one call on `["Delivery was fast", "It broke after one day"]` and prints each `{label, score}`. No script file is created.
- **Tutorial files:** these are verbatim copies of the current official code, which uses the promise API (`require('amqplib')`, `async main()`, `await amqp.connect(...)`) and declares every queue as a quorum queue (`arguments: { 'x-queue-type': 'quorum' }`). There are only these deliberate changes:
  1. **Connection URL:** `amqp.connect('amqp://localhost')` becomes `amqp.connect(process.env.RABBITMQ_URL)` in all four files, so the `.env` user is used and no password is written into a file.
  2. **Manual ack in `receive.js`:** the Hello World consumer uses `{ noAck: true }`, which breaks the constraint. Change it to `{ noAck: false }` and add `channel.ack(msg)` after the `console.log`. `worker.js` already uses `noAck: false`, `channel.ack(msg)` and `prefetch(1)` as published, so it is unchanged.
  - `new_task.js` and `worker.js` keep the durable `task_queue`, `persistent: true`, and the one-second-per-dot `setTimeout`, as published.
- **Env loading:** before running node, run `set -a; . ~/projects/Inference-engine/.env; set +a` in each terminal (the `.env` values are unquoted and shell-safe).

## Order of operations
1. `python3.11 -m venv ~/venvs/ie-model`, then `~/venvs/ie-model/bin/pip install --upgrade pip`.
2. Fetch the PyTorch install page, then run its macOS pip command inside the venv. Then `pip install transformers`.
3. Run the model check. The first run downloads the model to `~/.cache/huggingface`.
4. `mkdir -p ~/scratch/rabbit-tutorials && cd` into it, then `npm init -y` and `npm install amqplib`.
5. Fetch both tutorial pages and write the four files with the two changes above.
6. Run only the model check and `(cd ~/scratch/rabbit-tutorials && npm ls amqplib)`. Do not start `worker.js`, `receive.js` or any other long-running process. The Hello World run, the two-worker alternation and the kill test are the user's manual checks after `/build`.

## Error handling
- **PyTorch page doesn't load, or its command is unclear:** stop and report. Do not guess.
- **Model download fails (network or HF hub):** the pipeline raises an error, and the check counts as failed. No retry loop.
- **`RABBITMQ_URL` not set:** amqplib falls back to `guest`@localhost and fails with `ACCESS_REFUSED`. This is fixed by sourcing `.env`.
- **Broker down:** `await amqp.connect(...)` rejects, the rejection from `main()` goes unhandled, and Node 24 exits non-zero.
- **Worker killed mid-task:** with manual acks, the unacked message goes back to the queue when the channel closes, and the broker delivers it to the other worker. The code never uses `nack` or `reject` with requeue (hard rule 4).
- **Old `hello` or `task_queue` with different arguments (e.g. a classic, non-quorum queue):** declaring it fails with `PRECONDITION_FAILED`. Delete the queue in the management UI.

## Acceptance criteria → how met
1. **One POSITIVE and one NEGATIVE, each with a score:** the SST-2 model labels are `POSITIVE` and `NEGATIVE`. The single batched call prints two dicts with `score`.
2. **`npm ls amqplib` lists amqplib:** `npm install amqplib` records it in `package.json` and `node_modules`.
3. **Five `new_task.js` runs alternate between two workers:** `prefetch(1)` plus the broker's round-robin dispatch to two idle consumers, using short messages such as `"Task 1."` to `"Task 5."`.
4. **A stopped worker's task goes to the other:** run `node new_task.js "Long task.........."` (10 s) and press Ctrl+C on the worker that picks it up. No ack was sent, so RabbitMQ redelivers the message to the surviving worker, which prints it and then `[x] Done`.

## Verification
- `~/venvs/ie-model/bin/python --version` shows 3.11.x. The model check prints `POSITIVE` for the first text and `NEGATIVE` for the second.
- `(cd ~/scratch/rabbit-tutorials && npm ls amqplib)`.
- Hello World: `node receive.js` in one terminal and `node send.js` in another. `receive.js` prints `Hello World!` and the queue empties (it shows 0 unacked in the management UI).
- Work Queues: two `node worker.js` terminals, five `node new_task.js` runs to watch the alternation, then the long-task kill test.
