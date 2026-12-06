# spec

Writes the spec for a feature or chore, for approval at gate 1. Agent bundle (`claude-code`, planner model, 60 turns, 30 minutes).

## Inputs

`work_item`, `config` (required); `review_comments` (optional, set when regenerating after PR review).

## What it does

1. Reads the work item and config. Reads target repos only if they are checked out under `targets/`, through the read-only `spec-explorer` subagent.
2. Writes `specs/<NNNN>-<slug>/spec.md` and `slices.json` in the factory repo workspace (NNNN = issue number, 4 digits).
3. Returns `success` with `next: spec-review` and `outputs.spec_dir`, `outputs.title`; or `needs_human` with `questions` when the request is too vague.

The runner (publish action, `spec-pr`) commits the folder to a PR. This bundle never writes to GitHub.

## Check: `checks/spec_lint.py`

Env: `RESULT_PATH`, `WORKSPACE`, `INPUT_JSON` (for the work item labels). Fails (exit 1) when:

- `spec.md` lacks one of the 8 sections (matched case-insensitively by key words in `## ` headings);
- acceptance criteria are not a numbered list;
- `slices.json` is not a list of `{id:int, repo:"owner/name", title, acceptance:[int], depends_on:[int]}`, ids repeat, `depends_on` names a missing id, or `acceptance` names a criterion not in `spec.md`;
- the work item is tier 2 and the spec has no "contracts" or no "rollback".

It is skipped when the agent already returned something other than `success`.

## Tests

`tests/good` (passes) and `tests/bad-missing-section` (lint fails, so the runner would make it `needs_human`). Each has `input.json`, `fake_result.json`, `files/` (the workspace) and `expected.json`. Run by `engine/tests/test_bundles.py`.
