# QA feature: show build version in dashboard footer

## Problem & users
Dashboard testers cannot tell which build they are on. The dashboard footer should show the build version so testers can report it and compare it with the `VERSION` file.

## Acceptance criteria
1. The dashboard footer shows the build version, for example `v1.4.0`.
2. The version shown equals the content of the `VERSION` file for that build.
3. If the version cannot be read, the footer shows "version unknown" and the rest of the page still works.

## Out of scope
Nothing noted.

## Affected apps & repos
- `LijazS/factory-test`: dashboard (`factory-dev/dashboard/`) gets a footer version label.

## Design
Depends on questions 1 and 2. Proposed: the dashboard fetches the `VERSION` file from the site root at load, trims it, and writes it into a footer element in `index.html`. On a failed fetch it shows "version unknown". No new service or framework.

## Slices
| id | repo | title | criteria |
|---|---|---|---|
| 1 | LijazS/factory-test | Footer shows version from VERSION file | 1, 2, 3 |

## Test plan
- Criteria 1 and 2: Node unit test with a stubbed fetch returning `v1.2.3`; the footer text contains it. A check that the published site contains a `VERSION` file equal to the source one.
- Criterion 3: unit test with a failing fetch; the footer reads "version unknown".
- Run `bash factory-dev/scripts/check.sh`.

## Risks, open questions, rollback
1. No `VERSION` file exists in the repo today; `factory-dev/scripts/package.py` writes one at packaging time. Should we add a root `VERSION` file, or read the packaged one only? What does an unreleased build show?
2. How does `VERSION` reach the Pages site? Publishing it may need changes under `factory-dev/scripts/**` or `.github/**`, which factory policy forbids editing. Who makes that change?
3. Risk: `factory-dev/dashboard/tests/check-site-files.sh` may list site files and need updating.
4. Rollback: revert the slice; the footer returns to its prior state.
