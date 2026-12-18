# f10-3 README, design decisions

## Goal

Write the README and its design decisions.

## Scope

### README sections, in this order

1. One-line pitch
2. Live link
3. Architecture diagram (an image at docs/architecture.png)
4. How failure recovery works
5. Benchmark table and chart
6. Design decisions and trade-offs
7. What I'd do next
8. API examples
9. Quickstart

The roadmap's design constraint says proof comes right after the pitch and live link, and setup details come last.

Keep the existing Rollback section, after these sections.

### Quickstart and API examples

The quickstart and API examples are copied from existing scripts, `docker-compose.yml` and `.env.example`; no command is invented.

### Live link

- The live link is https://52-66-244-193.sslip.io.
- The README says `/health` is public and `/jobs` needs an API key.
- The README never contains a real key.

### How failure recovery works

- Take chaos numbers only from the saved chaos output.
- Search `specs/`, `PROGRESS.md` and `scripts/verify/` for it.
- If none exists, write the section without numbers and say so in one line.

### Benchmark table and chart

- Take benchmark numbers only from `bench/results.csv`.
- Show `bench/chart.png`.
- Say the runs used one Apple M2 laptop, with the load generator on the same machine.
- Say the first attempt at RATE=12 is kept in `bench/results-attempt1.csv`.
- State these limits:
  - Worker count was not verified for runs A, B, C, E and F (see the notes column).
  - Why more workers did not help without batching is unknown.
  - Latency in the overloaded runs A to F is mostly queue wait.
  - Small differences are within run-to-run noise.
  - `report.js` counts every client's jobs after the start time.

### Design decisions and trade-offs

Six `###` sub-headings:

1. Write to the DB before publishing
2. One message per job
3. Ack after the DB commit
4. Idempotent result write
5. Stateless workers
6. One PyTorch thread per worker

Each one gives:

- what it is
- why it was chosen
- its cost
- the file that implements it

The section also has at least one accepted trade-off. Document this one: when predict or the database write fails for a whole batch, every job in that batch loses one attempt.

### Writing style

- Plain, short sentences.
- No claim without evidence.

## Out of scope

- Any file not listed under Files.
- These files are still expected:
  - `scripts/verify/f10-3.sh`
  - `PROGRESS.md`
  - `specs/f10-3/`

## Files

- `README.md` (edit)
- `docs/architecture.png`

## Acceptance criteria

1. `grep -n '^## ' README.md` shows the sections in order, including Design decisions and Rollback.
2. `grep -n -A2 '^### ' README.md` shows six decisions, each with text.