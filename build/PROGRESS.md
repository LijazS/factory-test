# Build progress

The single place to see where the build is. Updated at the end of every phase and whenever a session stops mid-phase. The plan itself is `software-factory/docs/PLAN.md`.

**Current phase:** 2 — Build in a single repo + read-only UI

## Phases

| Phase | Name | Status | Started | Finished | Exit test |
|---|---|---|---|---|---|
| 0 | Skeleton and decisions | Done offline; exit test waits for owner | 2026-12-07 | 2026-12-07 | Pending (ISSUES #2) |
| 1 | Intake + spec | Done offline; exit test waits for owner | 2026-12-07 | 2026-12-07 | Pending (ISSUES #5) |
| 2 | Build in a single repo + read-only UI | Done offline; exit test waits for owner | 2026-12-07 | 2026-12-07 | Pending (ISSUES #9) |
| 3 | Multi-repo, GitHub App, reconciler | Done offline; exit test waits for owner | 2026-12-07 | 2026-12-07 | Pending (ISSUES #15) |
| 4 | Vuln-scan + sec-fix | In progress | 2026-12-07 | | |
| 4b | Sensors: the factory starts its own work | Not started | | | |
| 5 | Pen-test sandbox | Not started | | | |
| 6 | Release, UI actions, reporting | Not started | | | |
| 7 | Package and first pilot | Not started | | | |

Status values: Not started · In progress · Blocked · Done.

## Overnight run (approved by the owner, 2026-12-07 01:30 IST)

The owner asked for an unattended overnight build, phase by phase: Opus plans, orchestrates and reviews; Sonnet subagents code. Open decisions are taken provisionally and logged here and in ISSUES.md; nothing is pushed (the build machine can't reach github.com). Check-ins at 04:00, 06:45 and 09:15 IST resume the run if it stopped.

## Where the last session stopped

Usage limit hit about 01:45 IST; resumed at 04:00 after the 03:30 reset. Phases 1–3 built and checked locally. Starting Phase 4.

## Phase log

Newest first. One entry per finished phase: what was built, exit-test evidence, decisions made (ADR numbers), issues opened.

### Phase 3 — 2026-12-07 (overnight run)

- **Built:** GitHub App manifest + permissions table (each permission tied to a lane, test keeps them in sync); per-job App tokens with `GITHUB_TOKEN` fallback in intake/spec/build/fix; build and fix as a matrix, one PR per repo, sibling links, drafts until all green; `reconcile` (every 10 min + Refresh: merges → deploying → released via `version_url`, ready-when-green, stuck → needs-human, paused/dry-run read only); `review` bundle (read-only, COMMENT reviews only) with `engine-review` on factory PRs; runner `runtime`/`model` override for `models.review`; `record-activity` (activity log and receipts on `factory-data`); dashboard v1 gates (new request, spec/PR approve-merge-revise, spec edit, Refresh, Runs, Activity).
- **Checks:** `check.sh` passes: 171 Python tests, 131 engine Node tests, 75 dashboard tests, configs valid, 26 workflow files parse. actionlint/zizmor not run (not installed; download blocked).
- **Review fixes:** CONTRACTS stage names aligned with `labels.json` (`code-review`, `released`); a lone draft PR from a multi-repo item is now marked ready when green; reconciler skips items a person owns (needs-human/blocked).
- **Decisions:** ADR-031 (per-job App tokens, matrix per repo, reconciler), ADR-032 (factory reviews never approve).
- **Exit test:** not run — ISSUES #15.

### Phase 2 — 2026-12-07 (overnight run)

- **Built:** `publish` code-pr mode (commits the workspace on the parent SHA, fast-forward only); `dev` bundle (slice loop, tests first, commands from `factory.yml`); `bugfix` bundle with `repro_check` (failing test before the fix); `slop-guard` bundle (swallowed exceptions, loosened types, test tampering, hard-coded secrets, size, TODOs; `slop-guard: allow <rule>` to silence one line); budgets (`per_run_usd` vs `metrics.cost_usd` → needs-human); `policies.never_edit` merged into bundle deny paths; `engine-build` (on spec merge, plus `/factory revise`) and `engine-fix`; dogfood config `factory-dev/dogfood/factory.yml` and callers; dashboard v0 (plain HTML/ES modules, board, work item, spec viewer, PR status, token-paste sign-in, CSP); `engine-pages` and `ci-dashboard`.
- **Checks:** `check.sh` passes: 149 Python tests, 49 engine Node tests, 46 dashboard tests, schemas and three configs valid. slop-guard run on this repo: clean apart from one known oversized file.
- **Review fixes:** dashboard reads the engine's `prs` meta; dogfood config so the factory can build itself; runner passes `ENGINE_PATH` so overridden bundles still find shared checks; empty catches in the dashboard explained and marked.
- **Decisions:** ADR-029 (dashboard v0 with no framework), ADR-030 (Phase 2 builds only in the factory repo).
- **Exit test:** not run (needs GitHub, a model key and 15 real work items) — ISSUES #9.

### Phase 1 — 2026-12-07 (overnight run)

- **Built:** `CONTRACTS.md`; `bundle.schema.json`, `result.schema.json`; `bundle-runner` action with `claude-code`, `script` and `fake` adapters; `publish` (spec PR via the Git data API) and `check-permission` actions; `intake` script bundle (types, app, tier, duplicates, missing fields); `spec` agent bundle with explorer agent, spec-writing skill and `spec_lint` check; `engine-intake` now runs the intake bundle and dispatches `factory-spec`; `engine-spec` runs the spec bundle and opens a spec PR (draft in shadow mode); dogfood and template callers; `/factory spec` comment command; template CODEOWNERS.
- **Checks:** `check.sh` passes: 58 Python tests, 37 Node tests, schemas and configs valid, YAML parses. actionlint and zizmor not run locally.
- **Review fixes:** needs-human overlay now clears on the next normal update; `failed` intake results also get needs-human; nothing is dispatched when `policies.mode` is `paused`; intake no longer re-runs on reopen; ci-engine also watches caller workflows; status comments only trusted from bots.
- **Exit test:** not run (needs GitHub and a model key). Owner: add `ANTHROPIC_API_KEY` secret, open 10 real feature issues, expect 10 spec PRs (ISSUES #5).

### Phase 0 — 2026-12-07 (overnight run)

- **Built:** `engine/schemas/factory.schema.json`; template `factory.yml` (provisional test app Juice Shop); `engine/labels.json`; feature and bug issue templates; `load-config` and `set-status` actions with tests; reusable `engine-intake` (no-op), dogfood caller `factory-intake`, template caller; `ci-engine`, `ci-template`; `factory-dev/scripts/check.sh`.
- **Checks:** `check.sh` passes: 11 Python tests, 15 Node tests, schema and both configs valid, 8 YAML files parse. actionlint and zizmor run in CI only (not installed locally).
- **Review fix:** status comments are only trusted when written by a bot, so a pasted marker can't change stored state.
- **Exit test:** not run; needs GitHub. Owner: push, open a test issue, expect `stage:intake` + `type:feature` labels and one status comment (ISSUES #2).
- **Decisions:** ADR-015 provisional, ADR-028.
- **Not done:** GitHub App manifest spike (ISSUES #1). The owner approved continuing to the next phase without waiting.
