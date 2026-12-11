# Add a "Running the checks" line to factory-dev/README.md

## Problem & users
New contributors don't know how to run the local checks. One line in `factory-dev/README.md` should tell them to run `bash factory-dev/scripts/check.sh`.

## Acceptance criteria
1. The file `factory-dev/README.md` SHALL contain a line that includes the text `bash factory-dev/scripts/check.sh`.
   Example: grep -c "bash factory-dev/scripts/check.sh" factory-dev/README.md -> 1 or more.
2. The line SHALL start with the words "Running the checks" so a reader finds it by name.
   Example: `Running the checks: bash factory-dev/scripts/check.sh` -> line begins "Running the checks".
3. WHEN the change is made the system SHALL leave every file other than `factory-dev/README.md` unchanged.
   Example: git diff --name-only -> only `factory-dev/README.md`.

## Out of scope
Any other file. `factory-dev/scripts/check.sh` is under `never_edit`: needs a person (it is not changed here).

## Must not change
- Every other file.
- Existing text, table and links in `factory-dev/README.md`; only add the line.
- `factory-dev/scripts/**` (never_edit).

## Affected apps & repos
App `factory`, repo `LijazS/factory-test`, file `factory-dev/README.md`.

## Design
- Current: README has no mention of the local checks -> New: one added line after the "CI/CD, versioning and release SOPs" line: `Running the checks: run `bash factory-dev/scripts/check.sh` from the repo root before every commit.`

## Slices
1. Add the line to `factory-dev/README.md` (criteria 1-3).

## Test plan
- Criterion 1: grep for `bash factory-dev/scripts/check.sh` in the file.
- Criterion 2: grep for a line beginning `Running the checks`.
- Criterion 3: `git diff --name-only` lists only `factory-dev/README.md`.

## Risks, open questions, rollback
- Risk: very low, docs only.
- Open questions: Nothing noted.
- Rollback: revert the commit.
