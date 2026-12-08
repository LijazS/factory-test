# dev

Implements an approved spec, slice by slice, with tests. Agent bundle (`claude-code`, worker model, 80 turns, 45 minutes). Stage `build`.

## Inputs

`work_item`, `config`, `app`, `repo` (name plus `build`, `test`, `lint` commands), `spec_dir`, `slices`, `mode` (all required); `review_comments` (optional).

## What it does

1. Reads `spec.md` in `spec_dir` and the slices. Works in the target repo workspace (`repo` names it; the build workflow runs one run per repo of the app). Builds only the slices whose `repo:` matches (CONTRACTS.md section 11).
2. For each slice in dependency order: writes tests from the acceptance criteria, sees them fail, implements, then runs the repo's build, test and lint commands until green.
3. In `revise` mode it addresses every review comment on the existing branch.
4. Returns `success` with `next: code-review` and `outputs.slug`, `outputs.pr_body` ("What changed / How it was tested / Slices covered"), `outputs.slices_done`, `outputs.tests` (test files, command, criterion -> test names); or `needs_human` with `questions` when blocked.

The `publish` action (`code-pr`) commits the workspace changes to a PR. This bundle never writes to GitHub.

Each finished slice gets `status: done` in `<spec_dir>/slices.json` (the publish job rejects any other change to that file). Subagents: `slice-implementer`, `test-writer`, `code-explorer` (runs on `models.explore`), `self-reviewer`. Skills: `vertical-slices`, `test-first`, `pr-description`.

## Checks

- `checks/repo_commands.py`: runs the non-empty `repo.build`, `repo.test`, `repo.lint` with `bash -c` in the workspace (20 minutes each) and fails if any fails. It passes with a note when the repo has none.
- `checks/test_proof.py` (with `checks/base_head.py`, shared with bugfix): the tests in `outputs.tests` pass with the change and fail with the non-test changes stashed. Label `no-test-proof-ok` skips it.
- `checks/slop_guard.py`: runs `../../slop-guard/rules.py` (the slop-guard bundle's rules) and passes its exit code through. Passes with the note "slop-guard not installed" when that file is missing. Note: a client override of this bundle (in `OVERRIDES_PATH`) looks for a sibling `slop-guard` override.

## Limits

Denied paths: `.github/workflows/**`, `**/.env*`, `**/*.pem`, `**/*.key`. At most 40 files and 800 changed lines. The runner turns any violation into `needs_human`. The prompt also forbids editing lockfiles (except a dependency slice), and deleting or skipping tests.

## Tests

`tests/good` (adds a function and its test; passes) and `tests/bad-workflow-edit` (edits a workflow file; the runner returns `needs_human`). Each has `input.json`, `fake_result.json`, `files/` (copied into the workspace by the fake adapter), `base/` (the starting repo) and `expected.json`. Run by `engine/tests/test_dev_bugfix.py` through the runner with the fake adapter.
