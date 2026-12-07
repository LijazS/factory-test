# sec-fix

Fixes one security finding with proof that the scanner no longer reports it. Agent bundle (`claude-code`, worker model, 60 turns, 45 minutes). Stage `fix`. Chosen by `engine-fix` for work items of type `vuln` or `pentest` (CONTRACTS.md section 18).

## Inputs

`work_item`, `config`, `app`, `repo` (name plus `build`, `test`, `lint`) and `finding` (the normalised finding of CONTRACTS.md section 17) are required. `mode`, `review_comments` and `rescan_warning` are optional. `rescan_warning` is set by the workflow when the scanner could not be installed; the agent copies it into the PR body.

## What it does

| Finding | The agent |
|---|---|
| Dependency (has `package`) | Upgrades to `fixed_version`, the lowest fixing version, and lets the package manager rewrite the lockfile. A major version bump stops with `needs_human` "major upgrade needs a spec". |
| Code (SAST) | Patches the code the rule flags, with the smallest change, and adds a test when the repo has tests. |
| Secret | Removes it from the tree and reads it from the environment. The PR body has a "Rotate this secret" section. The value is never written anywhere. |
| Pen test (`tool: pentest`, has `poc`) | Fixes the code behind `endpoint` and turns the PoC into an automated test in the repo (HTTP-level test against the app run locally, or a unit test of the handler). Returns `outputs.poc_test {test_files, command}`. Never calls the live target. |

Returns `success` with `next: code-review` and `outputs.slug`, `outputs.pr_body`. The `publish` action (`code-pr`) opens the PR; this bundle never writes to GitHub.

## Checks

- `repo_commands.py`, `slop_guard.py`: copies of the `bugfix` ones.
- `poc_check.py` (pen-test findings only, others are skipped): the test files must exist and be new or changed, must not name the live target host, the command must pass with the fix and fail again when the non-test changes are stashed (like `bugfix`'s `repro_check`). Prints `PROOF: PoC test ... fails without the fix ... and passes with it`. For a pen-test finding `rescan_check` skips the rescan (no local scanner) and `poc_check` is the proof.
- `rescan_check.py`:
  1. Fails when the change adds `nosemgrep`, `nosec`, `gitleaks:allow` or `trivy:ignore`, or edits a scanner ignore file.
  2. Fails a dependency finding whose `fixed_version` has a higher major version than `installed_version` (also when the agent said success).
  3. Re-runs the scanner named in `finding.tool` (`semgrep`, `osv-scanner`, `gitleaks`, `trivy-config`) on the workspace. Passes only when the fingerprint is gone and the same finding is not reported at the same place (same rule and file; for a dependency, the same package at the same installed version). If the scanner is not installed it fails with a clear message, unless the env `FACTORY_RESCAN_OPTIONAL=1`. A tool with no local scanner (for example `pentest`) is skipped with a note.
  4. Runs the repo's `test` command when `repo.test` is set.

`fingerprint(finding)` in `rescan_check.py` follows CONTRACTS.md section 17 and must match the one in the `vuln-scan` bundle.

## Limits

Denied paths `.github/workflows/**`, `**/.env*`, `**/*.pem`, `**/*.key`; at most 40 files and 800 changed lines.

## Tests

`tests/sca-good` (dependency upgrade), `tests/sca-major` (agent stops on a major bump), `tests/secret-good` (secret removed), `tests/pentest-good` (PoC test fails before, passes after), `tests/pentest-weak-test` (the test also passes without the fix, so the check stops the run). Each has `input.json`, `fake_result.json`, `base/`, `files/` and `expected.json`. Run by `engine/tests/test_sec_fix_qa.py` with the fake adapter and fake scanner scripts on `PATH`.
