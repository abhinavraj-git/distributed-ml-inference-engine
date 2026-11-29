# f1-3 Model run and RabbitMQ warm-up

## Goal

Prepare the model check and the RabbitMQ tutorials outside the repo.

## Scope

- Create a Python 3.11 virtual environment at `~/venvs/ie-model`.
- Install `transformers` and `torch` following the official PyTorch install page for macOS (not guessed).
- Run `pipeline("sentiment-analysis", model="distilbert/distilbert-base-uncased-finetuned-sst-2-english")` on `["Delivery was fast", "It broke after one day"]`.
- In `~/scratch/rabbit-tutorials`, run `npm init -y` and install `amqplib`.
- Write the official RabbitMQ JavaScript "Hello World" and "Work Queues" tutorial files exactly as the tutorials show (read them first).
- Connect the tutorials to the step f1-2 RabbitMQ container with the user from `.env`.

## Out of scope

- Any app file in the repo.

## Files

- `~/venvs/ie-model` (create)
- `~/scratch/rabbit-tutorials` (create)

## Acceptance criteria

1. The model prints one `POSITIVE` and one `NEGATIVE` result, each with a score.
2. `(cd ~/scratch/rabbit-tutorials && npm ls amqplib)` lists `amqplib`.
3. With `node worker.js` running in two terminals and `node new_task.js` run five times, tasks alternate between the workers.
4. A worker stopped mid-task has its task delivered to the other worker.
