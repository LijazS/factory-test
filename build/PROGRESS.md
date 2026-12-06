# Build progress

The single place to see where the build is. Updated at the end of every phase and whenever a session stops mid-phase. The plan itself is `software-factory/docs/PLAN.md`.

**Current phase:** 1 — Intake + spec

## Phases

| Phase | Name | Status | Started | Finished | Exit test |
|---|---|---|---|---|---|
| 0 | Skeleton and decisions | Done offline; exit test waits for owner | 2026-12-07 | 2026-12-07 | Pending (ISSUES #2) |
| 1 | Intake + spec | In progress | 2026-12-07 | | |
| 2 | Build in a single repo + read-only UI | Not started | | | |
| 3 | Multi-repo, GitHub App, reconciler | Not started | | | |
| 4 | Vuln-scan + sec-fix | Not started | | | |
| 4b | Sensors: the factory starts its own work | Not started | | | |
| 5 | Pen-test sandbox | Not started | | | |
| 6 | Release, UI actions, reporting | Not started | | | |
| 7 | Package and first pilot | Not started | | | |

Status values: Not started · In progress · Blocked · Done.

## Overnight run (approved by the owner, 2026-12-07 01:30 IST)

The owner asked for an unattended overnight build, phase by phase: Opus plans, orchestrates and reviews; Sonnet subagents code. Open decisions are taken provisionally and logged here and in ISSUES.md; nothing is pushed (the build machine can't reach github.com). Check-ins at 04:00, 06:45 and 09:15 IST resume the run if it stopped.

## Where the last session stopped

Phase 1 in progress: contracts written (factory-dev/engine/CONTRACTS.md); bundle-runner, publish/check-permission actions and intake/spec bundles being built in parallel.

## Phase log

Newest first. One entry per finished phase: what was built, exit-test evidence, decisions made (ADR numbers), issues opened.

### Phase 0 — 2026-12-07 (overnight run)

- **Built:** `engine/schemas/factory.schema.json`; template `factory.yml` (provisional test app Juice Shop); `engine/labels.json`; feature and bug issue templates; `load-config` and `set-status` actions with tests; reusable `engine-intake` (no-op), dogfood caller `factory-intake`, template caller; `ci-engine`, `ci-template`; `factory-dev/scripts/check.sh`.
- **Checks:** `check.sh` passes: 11 Python tests, 15 Node tests, schema and both configs valid, 8 YAML files parse. actionlint and zizmor run in CI only (not installed locally).
- **Review fix:** status comments are only trusted when written by a bot, so a pasted marker can't change stored state.
- **Exit test:** not run; needs GitHub. Owner: push, open a test issue, expect `stage:intake` + `type:feature` labels and one status comment (ISSUES #2).
- **Decisions:** ADR-015 provisional, ADR-028.
- **Not done:** GitHub App manifest spike (ISSUES #1). The owner approved continuing to the next phase without waiting.
