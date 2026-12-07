# qa

Writes starter hidden acceptance tests for an approved spec. Agent bundle (`claude-code`, worker model, 40 turns, 30 minutes). Stage `verify`. Started by `/factory qa` through `engine-qa.yml` (CONTRACTS.md section 19).

## Inputs

`work_item`, `config`, `app`, `repo` (the app repo the tests are for) and `spec_dir` (in the workspace, the factory repo) are required; `review_comments` is optional.

## What it does

1. Reads the spec's acceptance criteria.
2. Writes 3 to 10 black-box tests and a `run.sh` into `OUTPUT_DIR/holdout/<app>/<repo-name>/`. `run.sh` gets `APP_DIR` (a checkout of the app PR), prints `FAIL: <name>` per failing test and exits non-zero on failure. `engine-verify.yml` runs it.
3. Returns `outputs.slug` and `outputs.pr_body`. The workflow copies the folder into a checkout of the holdout repo and publishes a `code-pr` on branch `qa/<issue>-<slug>`.

The workspace is read-only for the bundle (any change fails the run) and the bundle sees no app-repo code or token. This bundle never writes to GitHub.

## Checks

`checks/holdout_check.py`: the folder `holdout/<app>/<repo-name>/` exists, has a non-empty `run.sh` that uses `APP_DIR` and passes `bash -n`, has at least one other file, nothing else is under `holdout/`, no symlinks, at most 50 files and 1 MB.

## Tests

`tests/good` and `tests/no-run-sh`. Each has `input.json`, `fake_result.json`, `base/` (the workspace with the spec), `out_files/` (copied into `OUTPUT_DIR` by the test's fake adapter, since the stock fake adapter copies only into the workspace) and `expected.json`. Run by `engine/tests/test_sec_fix_qa.py`.
