---
description: Test and review a feature branch
argument-hint: <id>
allowed-tools: Read, Write, Edit, Bash, Agent
---

For feature $0, run these agents one after another, never in parallel:

1. Run `test-writer`.
2. Run `test-runner`. On FAIL, fix the source and rerun `test-runner`, at most twice.
3. Run `code-reviewer`. If `specs/$0/review.md` lists MUST-FIX items, apply them and rerun `test-runner` once.

Print the last `test-runner` result.

Do not explain. Do not ask questions. Do only these steps, then stop.
