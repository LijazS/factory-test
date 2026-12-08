## Problem & users
The engine README (`factory-dev/engine/README.md`) does not say how to run the engine's unit tests. Contributors to the engine have to find the commands in `AGENTS.md` or `check.sh`. A short "Run the tests" section fixes that.

## Acceptance criteria
1. `factory-dev/engine/README.md` has a `## Run the tests` section.
2. The section lists the Python command: `python3 -m unittest discover -s factory-dev/engine/tests`.
3. The section lists the Node command: `node --test "factory-dev/engine/tests/**/*.test.js"`.
4. The section says the commands run from the repo root.
5. The section mentions `bash factory-dev/scripts/check.sh` as the way to run all local checks.
6. No file other than `factory-dev/engine/README.md` changes (plus `CHANGELOG.md` if the repo rule requires an entry).

## Out of scope
- Changing tests, scripts or CI.
- Documenting the dashboard, GitHub App or template tests.

## Affected apps & repos
- `LijazS/factory-test`: `factory-dev/engine/README.md` gets the new section.

## Design
Add a `## Run the tests` section after "Rules" and before "CI and release". It holds the two commands in a code block, a note that they run from the repo root, and a pointer to `check.sh`. The commands match `AGENTS.md`. The README is not under a `never_edit` path (only `actions`, `runtime` and `bundles` are).

## Slices
| Id | Repo | Title | Criteria |
|---|---|---|---|
| 1 | LijazS/factory-test | Add "Run the tests" section to engine README | 1–6 |

## Test plan
- Criteria 1–5: read the README section; a grep for `## Run the tests`, `unittest discover` and `node --test` finds them.
- Criteria 2 and 3: run both commands from the repo root and confirm they start.
- Criterion 6: check the diff lists only the expected files.
- Run `bash factory-dev/scripts/check.sh`.

## Risks, open questions, rollback
- Risk: the commands drift from `check.sh`. The README points to `check.sh` as the source of truth.
- Open question 1: `check.sh` also passes `*.test.mjs` files to `node --test`; the issue lists only the `.test.js` form. This spec follows the issue and `AGENTS.md`. Should the `.mjs` glob be added too?
- Rollback: revert the commit; docs only.
