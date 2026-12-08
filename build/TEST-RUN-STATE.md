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
| A | Feature flow: issue #1 + #14 | done 00:35 | intake+spec PASS; build FAIL (same as B1: no shell allowlist); later steps untested. #1 and #14 left at building+needs-human |
| B | Bug fix lane, FACTORY_STOP, sensors (demo-fail.yml) | done 00:30 | bug lane FAIL (no shell allowlist → agent can't run tests); stop PASS; sensors PASS with gaps. Cleanup done (FACTORY_STOP deleted, demo-fail.yml removed). Left #3 needs-human |
| C | Dashboard (all routes, New request, XSS, confirms, data, Refresh) | done 00:20 | 12 gaps; blocker: New request form fields don't render (views.js replaceChildren array). Created issues #11 #12 #13 |
| D | Model-free lanes + prompt injection / forged meta | done 00:40 | all lanes PASS (onboard blocked by test-fixture secrets); injection/forgery PASS. Left #16 #17 #19 (spec PR #20) |

Cleanup to verify at the end: FACTORY_STOP deleted; .github/workflows/demo-fail.yml removed.

## Findings (merged)
### Dashboard (tester C)
1. BLOCKER New request fields render as "[object HTMLDivElement]" — views.js ~298 replaceChildren(array); test fakes flatten (views.test.js:18, v4.test.js:23).
2. Merge dialog hides failing checks on drafts; Enter confirms (focus on confirm).
3. No way to answer needs-human items from the item page (comment / resume / close); PR comments not shown.
4. Pen test Start enabled without an authorization file.
5. Narrow window: nav clips, Settings/Engine unreachable.
6. Runs: 100 rows of skipped runs, no filter/hide-skipped, no issue link.
7. QA lists spec PRs; slow N+1 requests.
8. Unknown routes silently show Board; #/item/9999 error names the comments endpoint.
9. Raw ISO time on item page; "Run: run" link text.
10. Settings dead end without factory.yml (reads root factory.yml; dogfood config is factory-dev/dogfood/factory.yml); VIEW SPEC on items without spec; Generate spec offered on bugs in fixing.
11. 404 console noise from optional probes.
PASS: routes, XSS (all vectors inert), confirm dialogs, data correctness, Refresh.
### Engine (tester B)
B1. CRITICAL claude-code adapter has no --allowedTools; bundles' tools.shell allowlist unimplemented → agent can't run node/bash tests headless → bugfix/dev can't prove anything (#3 ended needs-human).
B2. needs_human drops the agent's patch (only in an artifact) — link it in the status comment.
B3. Sensors: double "passing again" text; status rewrite overwrote the needs-human explanation; sensor close labelled stage:released; issue never closes if the workflow file is deleted.
B4. Stopped runs show green — add a visible summary/warning.
B5. [vuln] issues #4–#9 have no stage label; every issue comment triggers 5 skipped workflows (noise).
PASS: FACTORY_STOP (reconcile/sensors read-only; others skip), sensor open/no-duplicate/close-on-pass.
### Feature lane (tester A) — added to engine fixer as F1–F5
F1 repo_commands failure has no detail in log/comment. F2 needs_human state confusing (building+needs-human; raw agent prose). F3 spec merged during FACTORY_STOP never resumes. F4 /factory revise on an issue silently ignored. F5 confirm reconcile cron.
Orchestrator changes: dogfood test command → dashboard tests (check.sh needs Python deps and minutes); blank issues disabled.

### Scheduled lanes + security (tester D)
D1 activity/receipts never written. D2 bot trust = any Bot (should be factory App login). D3 issues opened during STOP never get intake after resume. D4 scanners/onboard flag test fixtures; gitleaks severity medium. D5 onboard ignores config test/stack. D6 spec asks if never_edit may be overridden. D7 evidence double zip; report counts overlay as stage.

## Fixes (round 1, in progress)
| Fixer | Scope | Status |
|---|---|---|
| Dashboard fixer | dashboard items 1–11 | done, reviewed, committed b2eddbc (153 tests) |
| Engine fixer | B1–B5, F1–F5, D1–D3 | done, reviewed, committed (389 engine Node tests, Python suite OK) |
| Scan/onboard fixer | D4–D7 | done, reviewed, committed 7cc3811 (+ onboard config wiring by orchestrator) |
After all three: Opus review → commit → owner pushes → re-test lanes (feature build, bug fix, dashboard New request).

## Round 2 (next)
Owner: push; add repo variable FACTORY_BOT_LOGIN = lijazs-factory[bot]; then re-test: feature build (#1/#14 via /factory build), bug lane (#3 via a new bug), dashboard New request, sensors close, activity on factory-data.
Known leftovers: activity lines warn in intake/spec/build/fix (their status tokens lack contents:write); evidence artifact is a zip inside a zip; FACTORY_BOT_LOGIN should be written/checked by setup.

## Round 3 build (started 2026-12-09 01:40 IST) — plan: build/PLAN-NEXT.md
Owner said "start the work"; default shell `open` for dev/bugfix/sec-fix accepted.
| Batch | Scope | Status |
|---|---|---|
| Fixer A | A1–A5 open shell + network lock | done 098dd67 + Opus fix 63197d8 (no GitHub hosts, lock failure fails job) |
| Fixer B-spec | B1–B6, B9 spec bundle + spec_lint | done d000fc7, Opus reviewed OK |
| Fixer B-build | B7, B8, B10 slice loop, test-first proof, token budget | done 6333c4e, Opus reviewed; all suites green (Py 24 modules, Node 390+153+12) |
| Then | B11 spec review (tier 2), C1–C2 evals/report, Opus review, owner push, round-2 testers | pending |
Resume: check `git log --oneline -10`; re-launch any batch whose commit is missing.
Next: owner pushes (git pull --rebase personal main; git push personal main), sets repo variable FACTORY_BOT_LOGIN=lijazs-factory[bot]; then real runs to check the network lock, then round-2 testers; B11 + C1–C2 after.
