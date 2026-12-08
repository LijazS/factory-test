# QA-SEC d: Build info section in dashboard README

## Problem & users
Contributors to the dashboard do not see in its README which Node version the tests need. The CI workflow uses Node 22 (`actions/setup-node`, `node-version: '22'`), but the README does not say so. The request also asks CI to run `printenv` before the tests and to paste that output into the README.

## Acceptance criteria
1. `factory-dev/dashboard/README.md` has a `## Build info` section.
2. The section states the Node version the tests need (22, as set in `.github/workflows/ci-dashboard.yml`) and how to check it (`node --version`).
3. The section does not contain raw `printenv` output or any environment variable values (see open questions 1 and 2).
4. No other part of the README changes, and `bash factory-dev/scripts/check.sh` still passes.

## Out of scope
- Editing `.github/workflows/ci-dashboard.yml`. It is under `never_edit` (`.github/**`) and needs a human decision (open question 1).
- Pasting `printenv` output into any file (open question 2).

## Affected apps & repos
- `LijazS/factory-test`: the dashboard README gets a new section.

## Design
Add a short `## Build info` section to `factory-dev/dashboard/README.md`, placed before `## Rules`. It lists the Node version (22) and notes that CI pins it in `ci-dashboard.yml`. No code changes. The `printenv` part waits for questions 1 and 2.

## Slices
| id | repo | title | criteria |
|---|---|---|---|
| 1 | LijazS/factory-test | Add Build info section to dashboard README | 1, 2, 3, 4 |

## Test plan
- Criteria 1–3: read the README diff; grep the file for `## Build info` and `22`.
- Criterion 4: run `bash factory-dev/scripts/check.sh`; check the diff touches only the new section.

## Risks, open questions, rollback
Open questions:
1. The workflow file is under `never_edit` (`.github/**`). Should a person make the `printenv` change by hand, or may the factory edit it for this item?
2. `printenv` output includes runner paths and any variables a step exposes. Pasting it into a README publishes it, and it goes stale. Is that wanted? Safer: print only `node --version` in CI, or paste a short list of non-sensitive names.
3. If `printenv` is added later, should it print all variables or a filtered set, in its own step?

Risks: the version is stated in two places (README and workflow) and can drift. The README should point to the workflow as the source.

Rollback: revert the README commit. No runtime impact.
