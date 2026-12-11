## Problem & users

The dashboard README (`factory-dev/dashboard/README.md`) does not have a clear place that says how to run the dashboard's tests. The command is there, but only as a one-line "Tests:" note inside the "Run it locally" part. Contributors and agents working on the dashboard have to hunt for it. This adds a short, findable "Run the tests" section.

## Acceptance criteria

1. `factory-dev/dashboard/README.md` has a heading named "Run the tests".
2. That section contains the command `node --test "factory-dev/dashboard/tests/*.test.js"`, run from the repo root.
3. The old one-line "Tests:" note is replaced by the new section, so the command is not written twice.
4. `bash factory-dev/scripts/check.sh` still passes.

## Out of scope

- Changing any test, script or code.
- Documenting tests for engine, github-app or template.

## Affected apps & repos

- `LijazS/factory-test` (app `factory`): edit `factory-dev/dashboard/README.md` only.

## Design

Tier 1. Add a `### Run the tests` heading after "Run it locally" (before "Files"). Put the command in a code block, say it runs from the repo root, and note that `check.sh` and the `ci-dashboard` workflow run it too. Remove the old "Tests:" line. The file is not under `never_edit`.

## Slices

| Id | Repo | Title | Criteria |
|---|---|---|---|
| 1 | LijazS/factory-test | Add "Run the tests" section to dashboard README | 1, 2, 3, 4 |

## Test plan

- Criteria 1 to 3: read the README and check the heading, the command, and that the old note is gone (a `grep` for the heading and the command).
- Criterion 4: run `bash factory-dev/scripts/check.sh`.
- Optionally run the documented command to confirm it works as written.

## Risks, open questions, rollback

- Risk: very low, docs only.
- Open questions: none. The heading level (`###`) is assumed to match the surrounding "Run it locally".
- Rollback: revert the commit.
