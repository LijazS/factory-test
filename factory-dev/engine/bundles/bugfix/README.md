# bugfix

Fixes a bug with proof: reproduce first, fix second. Agent bundle (`claude-code`, worker model, 80 turns, 45 minutes). Stage `fix`.

## Inputs

`work_item`, `config`, `app`, `repo` (name plus `build`, `test`, `lint` commands) required; `mode` and `review_comments` optional.

## What it does

1. Writes a test that fails because of the bug, and confirms it fails.
2. If it cannot reproduce the bug within its budget: `needs_human`, saying what it tried.
3. Fixes the code, confirms the test passes and runs the repo's build, test and lint commands.
4. Returns `success` with `next: code-review` and `outputs.slug`, `outputs.pr_body` (with "Failing before / Passing after"), `outputs.repro` = `{test_files: [paths], command}`.

The `publish` action (`code-pr`) commits the workspace changes to a PR. This bundle never writes to GitHub.

Subagents: `bug-reproducer`, `fixer`, `code-explorer` (runs on `models.explore`). Skills: `reproduce-first`, `pr-description`.

## Checks

- `checks/repo_commands.py` and `checks/slop_guard.py`: same as in the `dev` bundle (copies, so the bundle stands alone).
- `checks/base_head.py`: the stash-and-rerun logic shared with the dev bundle's `test_proof`.
- `checks/repro_check.py`: needs `outputs.repro.test_files` unless the work item has the label `no-repro-ok`. Runs `repro.command` with the fix (must pass), stashes every changed non-test file with `git stash push -u`, runs it again (must fail), then pops the stash. The workspace is restored even on errors. Fails with a clear message when the test does not fail before or does not pass after, or when only tests changed.

## Limits

Same as `dev`: denied paths `.github/workflows/**`, `**/.env*`, `**/*.pem`, `**/*.key`; at most 40 files and 800 changed lines.

## Tests

`tests/good` (a buggy function, its fix and a test; passes) and `tests/no-repro` (a fix without a repro test; the runner returns `needs_human`). Each has `input.json`, `fake_result.json`, `files/` (copied into the workspace by the fake adapter), `base/` (the starting repo) and `expected.json`. Run by `engine/tests/test_dev_bugfix.py` through the runner with the fake adapter.
