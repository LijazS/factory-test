# Build progress

The single place to see where the build is. Updated at the end of every phase and whenever a session stops mid-phase. The plan itself is `software-factory/docs/PLAN.md`.

**Current phase:** 0 — Skeleton and decisions

## Phases

| Phase | Name | Status | Started | Finished | Exit test |
|---|---|---|---|---|---|
| 0 | Skeleton and decisions | In progress | 2026-12-07 | | |
| 1 | Intake + spec | Not started | | | |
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

Phase 0 in progress: schema, template config, labels and issue templates done; actions, intake workflow and CI being built.

## Phase log

Newest first. One entry per finished phase: what was built, exit-test evidence, decisions made (ADR numbers), issues opened.
