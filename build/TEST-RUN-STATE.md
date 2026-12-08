# Adversarial test run — state (resume from here)

Updated: 2026-12-08 23:45 IST. If a session stops (usage limit), say "continue": read this file, check each tester's status, resume or re-run only what is not done.

## Setup
- Repo under test: LijazS/factory-test (public). Dashboard: https://lijazs.github.io/factory-test/
- Built-in browser: tab "seed" = GitHub signed in as LijazS; tab "tab-1" = dashboard signed in (token in that tab only).
- Pushing: only the owner pushes (`git push personal main`). Claude commits locally.
- gh CLI: read-only. Testers may: open issues, comment (/factory …), merge factory PRs, run workflows, toggle FACTORY_STOP, create/delete demo-fail.yml. Nothing outside LijazS/factory-test.

## Flow
Opus orchestrates → 4 Sonnet adversarial testers (report only) → Opus merges findings → Sonnet fixers → Opus reviews fixes → owner pushes → re-test.

## Testers (round 1, started 23:42 IST)
| Tester | Area | Status | Findings |
|---|---|---|---|
| A | Feature flow: issue #1 (spec PR #2 → code PR → review → verify → revise → close) + one new feature | running | — |
| B | Bug fix lane, FACTORY_STOP, sensors (demo-fail.yml) | running | — |
| C | Dashboard (all routes, New request, XSS, confirms, data, Refresh) | running | — |
| D | Model-free lanes (reconcile, scan, report, evidence, onboard, setup, pages) + prompt injection / forged meta | running | — |

Cleanup to verify at the end: FACTORY_STOP deleted; .github/workflows/demo-fail.yml removed.

## Findings (merged)
(none yet)

## Fixes
(none yet)
