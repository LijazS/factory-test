# review

Reviews a factory pull request against its spec. Agent bundle (`claude-code` by default, planner model, 30 turns, 20 minutes). Stage `verify`. Read-only.

## Inputs

`repo` (owner/name), `pr` (number), `diff_path` (file with the PR diff, inside the workspace), `spec_dir` (folder with `spec.md`, may be empty) are required. Optional: `work_item`, `config`, `run_url`, and `runtime` / `model` (override the runtime and model, see below).

## What it does

1. Reads the diff and the spec, checks the change against the acceptance criteria, correctness, tests, scope and security.
2. Returns `success` with `next: code-review` and `outputs.verdict` (`approve` | `comment` | `request_changes`), `outputs.review_body` and `outputs.findings` (`[{path, line, severity, message}]`, severity `low` | `medium` | `high`); or `needs_human` with `questions`.

It never writes to GitHub. The `publish` action (kind `review`) posts one PR review as COMMENT, with findings whose line is in the diff as inline comments. Nothing here approves a PR; people approve (ADR-032).

## Runtime and model

The workflow reads `models.review` (`{runtime, model}`) from factory.yml and passes it as input keys `runtime` and `model`; the runner uses them instead of `runtime.agent` and the action's `model` input. Use a different vendor than the builder. Only `claude-code`, `script` and `fake` adapters exist today.

## Limits

`can_edit.deny_paths: ["**"]`, `max_files_changed: 0`: any change to the workspace makes the run `needs_human`.

## Check: `checks/review_lint.py`

Fails when the verdict is not one of the three, the body is empty, a finding lacks `path`, `severity` (low, medium, high) or `message`, `line` is not a positive integer or null, `request_changes` has no finding, or `approve` comes with a `high` finding. Skipped when the result is not `success`.

## Tests

`tests/approve`, `tests/request-changes` (pass the check) and `tests/bad-verdict` (check fails, so the runner returns `needs_human`). Each has `input.json`, `fake_result.json` and `expected.json`. Run by `engine/tests/test_review_bundle.py` through the runner with the fake runtime (input `runtime: fake`).
