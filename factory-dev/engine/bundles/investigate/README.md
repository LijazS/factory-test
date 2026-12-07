# investigate

Read-only incident analysis. Agent bundle (`claude-code` by default, planner model, 30 turns, 20 minutes). Stage `verify`. CONTRACTS.md section 29.

## Inputs

Required: `work_item` (the issue), `runbooks` (`[{name, description, environment}]`, built from `ops.runbooks` in factory.yml), `releases` (recent records from `factory-data/releases`), `merged_prs` (recent merged `factory/*` pull requests of the app's repos), `failed_runs` (recent failed workflow runs of those repos). The last three are lists and may be empty. Optional: `config`, `run_url`, and `runtime` / `model` (from `models.investigate`, like review).

## What it does

Compares the time of the incident with the releases, merged pull requests and failed runs, and returns `success` with `outputs.analysis` (markdown), `outputs.evidence` (`[{source, detail}]`, at least one) and `outputs.runbooks` (up to 3 names from the input list; an empty list when none fits). Or `needs_human` with `questions`.

It never writes to GitHub and never runs a runbook. `engine-investigate.yml` posts the analysis as one comment on the issue and lists the suggested runbooks with their descriptions; a person starts one through `factory-ops` (engine-ops), which waits for the runbook's environment approval.

## Limits

`can_edit.deny_paths: ["**"]`, `max_files_changed: 0`: any change to the workspace makes the run `needs_human`.

## Check: `checks/investigate_lint.py`

Fails when the analysis is empty, there is no evidence entry (each needs `source` and `detail`), `runbooks` is not a list of names, more than 3 names are given, a name repeats, or a name is not in the input's `runbooks` list (that is, not in `ops.runbooks`). Skipped when the result is not `success`. Emits a `PROOF:` line.

## Helpers: `investigate.js`

Used by the workflow, not by the agent: `collectFacts` (reads releases, merged PRs and failed runs through the API, a few of each), `runbookList` (the input list from config) and `renderComment` (the issue comment, with only runbooks that exist in config).

## Tests

`tests/good`, `tests/no-runbook-fits` (pass), `tests/unknown-runbook` and `tests/too-many` (the check fails, so the runner returns `needs_human`). Each has `input.json`, `fake_result.json` and `expected.json`. Run by `engine/tests/test_investigate_bundle.py` through the runner with the fake runtime; `engine/tests/investigate.test.js` covers the helpers.
