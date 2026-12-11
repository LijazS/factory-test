# Build progress

The single place to see where the build is. Updated at the end of every phase and whenever a session stops mid-phase. The plan itself is `software-factory/docs/PLAN.md`.

**Current round:** 5 — first real runs on GitHub (`build/HANDOFF-ROUND5.md`) of the round-4 build (`build/PLAN-ROUND4.md`). **Current step:** 2, T1 exit test (waiting for the owner's first Feature issue).

## Round 5 (first real runs on GitHub)

### 2026-12-11 — step 1, CI green

- **Local checks:** `check.sh` cannot pass on native Windows (symlinks, Linux paths; ISSUES #101), so it now runs in WSL with actionlint 1.7.7 and zizmor 1.33.1, the versions `ci-engine` uses. Python 721, engine Node 492, dashboard 66; actionlint clean.
- **zizmor, first run:** one high finding, `dangerous-triggers` on `workflow_run` in `factory-pages.yml`: a false positive, ignored inline with the reason (ISSUES #99). check.sh now uses the same `--min-severity medium` as CI (ISSUES #100).
- **Settings:** `.claude/settings.json` allows read-only `gh` (`run list`, `run view`, `issue view`, `pr view`) and only `git push origin main`; `gh` write commands and force-pushes are denied.
- **GitHub:** on `ebd6716` `ci-engine` (tests and lint, with zizmor's first run on GitHub clean) and `ci-template` are green. The failed `ci-engine` on `d8d604c` was the zizmor finding fixed in `f6f1cbd`. Step 1 done.

### 2026-12-12 — step 2, T1 exit test (Feature)

- **Issue #21** (Feature form, app `factory`: add a check.sh line to `factory-dev/README.md`). Form labels `type:feature`, `stage:intake` applied.
- **Intake:** failed, run 48847904616: the identity action could not load (`vars` in an action description, ISSUES #103). Fixed; intake to be re-run by hand for #21.
- **Intake (re-run by hand, 48851902957):** passed with the built-in token. `github-actions` set `stage:spec-drafting`, `app:factory`, `tier:1` and posted the status comment.
- **Spec (48851954906):** draft spec PR #22 (shadow mode) by `github-actions`: 3 criteria, one docs-only slice. Owner marked it ready and merged it.
- **Build (48852617879):** started by the merge (`pull_request` closed). The agent added the one README line, but `test_proof` failed: no tests for a docs-only change, so the item went to needs-human (ISSUES #106). The override label was missing from setup (#104), and a `return` in `finally` warning showed in the log (#105). Both fixed. Next: owner adds `no-test-proof-ok` and comments `/factory build`.
- **Build again (`/factory build`, command 48857271589, build 48857295837):** the command started the build; code PR #23 (draft) opened by `github-actions` with Proof 3 of 3 (repo_commands, slop_guard, test_proof via the label) and a receipt link. Review and verify did not run: `action_required` with no jobs (ISSUES #107). Fixed for the next builds; for #23 the owner starts them by hand.

## Round 4 (trust-first)

| Phase | Name | Status | Started | Finished | Exit test |
|---|---|---|---|---|---|
| T0 | Re-baseline docs | Done (owner approved) | 2026-12-10 | 2026-12-10 | Owner sign-off |
| T1 | Identity layer | Done offline; GitHub run pending | 2026-12-10 | 2026-12-10 | Pending: bug order on factory-test with no App secrets |
| T2 | Dashboard without sign-in | Done offline; GitHub run pending | 2026-12-10 | 2026-12-10 | Pending: dashboard on factory-test, buttons through GitHub |
| T3 | migrate-ci lane | Removed (ADR-043) | 2026-12-10 | 2026-12-10 | Fixture pipeline migrates; real GitLab pipeline pending |
| T4 | Evidence packs | Done offline; attestation untested on GitHub | 2026-12-10 | 2026-12-10 | Offline verifier passes on generated packs (tests) |
| T5 | Business report | Done offline | 2026-12-10 | 2026-12-10 | Hand-calculated cases match (tests) |
| T6 | Trust ladder and learnings | Done offline | 2026-12-10 | 2026-12-10 | Seeded promotion/demotion and learning-in-prompt pass (tests) |
| T7 | Pilot kit and pitch | Docs done; adversarial re-run pending | 2026-12-10 | | Pending: fresh setup from the guide; re-run testers on GitHub |

- 2026-12-10 evening: migrate-ci lane removed, ADR-043. Code, workflows, tests, fixtures, docs and the "migrations done" report number are gone; ISSUES rows for the lane are closed.

Round 3 (`build/PLAN-NEXT.md`) is committed locally and waiting for the owner to push.

### Round 4 validation and fixes — 2026-12-10 afternoon

- **Validated (HANDOFF-ROUND4 section A):** `check.sh` matched the handoff (Python 875, engine Node 497, dashboard 69, 79 workflow files). Wiring: all 23 `engine-*.yml` have dogfood and template callers with matching inputs, secrets and permissions; all 114 action paths exist; package output clean. Agent jobs hold no write token, App key, client token or OIDC; no `${{ }}` in any of 211 `run:` steps; `/factory` order and grammar sound; team-rules block held against 12 hostile inputs; ladder, hash chain and `business.js` correct by hand and by script.
- **Not run:** actionlint and zizmor (no package network on the build machine or the cloud workspace; ISSUES #99).
- **Found and fixed:** pen-test authorization (owner, emergency contact, targets) published on Pages (high, #89); security titles and the full report on Pages (#90); migrate publish checks missed several injection forms and trusted the agent-written report (#91); converter ran `when: manual` deploys automatically and broke failure notifiers (#94, #95); hash chain float mismatch (#93); six prompts without the data-only rule (#88); schema required `github_app` (#86); command echo (#87, part).
- **Section B done offline:** #80 pinned installs (no hashes yet); #81 client-token guidance; #82 diagrams re-rendered (one FLOWS diagram never rendered); empty `examples/auth-helper/` removed.
- **Commits:** `4a7c98c`, `014199b`, `fe0dbf8`, `5c55579`, `40492e9`, `73f0abb`, `390e060`, `c60d6b8`, `c2b065b`, `1e6768a`. `check.sh` after all of them: exit 0, Python 891, engine Node 499, dashboard 66 (three pen-test parser tests replaced by summary tests).
- **Still needs the owner / GitHub:** push (force-with-lease), T1/T2/T7 exit tests, the "to verify" rows (#51-#76, #84, #85, #94, #95, #99), a real `.gitlab-ci.yml` for migrate-ci, decisions on the threat-model gaps and #98.

### Where the overnight run stands (round 4) — 2026-12-10 morning
- All of T1–T7 built and committed offline; `check.sh` passes (Python 875, engine Node 497, dashboard 69; schemas, configs, 79 workflows parse). actionlint/zizmor can't be installed on this machine (no network to github.com/PyPI), so they haven't run.
- Independent review done: 0 critical, 1 high, 6 medium, 8 low; high, M1–M4 and the lows fixed with tests (ISSUES #83); M5 (unpinned installs) and M6 (client token scope) recorded as #80, #81.
- History rewritten twice to remove Claude co-author/session trailers and mentions; all 120 commits authored and committed by LijazS. Local backup branch `backup/before-trailer-rewrite`. Pushing needs `git push --force-with-lease origin main` (owner's call).
- git can't delete its own lock files in this folder from the cloud session, so leftovers were moved to `.git/stale-locks/` (safe to delete).
- Next (needs GitHub, so the owner): push, then run the T1/T2 exit tests on factory-test, verify ISSUES "to verify" rows (#51–#57, #66–#69, #72, #74–#76), run actionlint/zizmor in CI, try migrate-ci on a real GitLab pipeline, re-render diagrams (#82).
- Running check.sh on the mounted folder is slow; run it on a copy: `rsync -a --delete --exclude node_modules <repo>/ ~/work/repo/ && cd ~/work/repo && bash factory-dev/scripts/check.sh`.

## Rounds 1–3 (PLAN.md phases)

## Phases

| Phase | Name | Status | Started | Finished | Exit test |
|---|---|---|---|---|---|
| 0 | Skeleton and decisions | Done offline; exit test waits for owner | 2026-12-07 | 2026-12-07 | Pending (ISSUES #2) |
| 1 | Intake + spec | Done offline; exit test waits for owner | 2026-12-07 | 2026-12-07 | Pending (ISSUES #5) |
| 2 | Build in a single repo + read-only UI | Done offline; exit test waits for owner | 2026-12-07 | 2026-12-07 | Pending (ISSUES #9) |
| 3 | Multi-repo, GitHub App, reconciler | Done offline; exit test waits for owner | 2026-12-07 | 2026-12-07 | Pending (ISSUES #15) |
| 4 | Vuln-scan + sec-fix | Done offline; exit test waits for owner | 2026-12-07 | 2026-12-07 | Pending (ISSUES #22) |
| 4b | Sensors: the factory starts its own work | Done offline; exit test waits for owner | 2026-12-07 | 2026-12-07 | Pending (ISSUES #28) |
| 5 | Pen-test sandbox | Done offline; exit test waits for owner | 2026-12-07 | 2026-12-07 | Pending (ISSUES #31) |
| 6 | Release, UI actions, reporting | Done offline (ops-sync deferred); exit test waits for owner | 2026-12-07 | 2026-12-07 | Pending (ISSUES #36) |
| 7 | Package and first pilot | Offline parts done; security fixes in progress; pilot is the owner's | 2026-12-07 | | Pending (ISSUES #41) |

Status values: Not started · In progress · Blocked · Done.

## Overnight run (approved by the owner, 2026-12-07 01:30 IST)

The owner asked for an unattended overnight build, phase by phase: Opus plans, orchestrates and reviews; Sonnet subagents code. Open decisions are taken provisionally and logged here and in ISSUES.md; nothing is pushed (the build machine can't reach github.com). Check-ins at 04:00, 06:45 and 09:15 IST resume the run if it stopped.

## Where the last session stopped

Usage limit hit about 01:45 IST; resumed at 04:00 after the 03:30 reset. Phases 1–4 built and checked locally. Usage limit hit ~06:15 IST 07-Dec (two Phase 4 builders cut off); computer offline at the 09:15 checkpoint; resumed 18:41 IST at the owner's request. Check-ins scheduled 21:15, 23:45, 02:15, 04:45, 07:15 and 09:00 (summary). Phases 4b–6 done. Phase 7 offline parts committed 08-Dec 01:20 IST (computer was offline at the 21:15 and 23:45 check-ins; owner restarted at 01:04). Independent security review found 1 critical, 2 high, 3 medium issues; all fixed and committed 08-Dec. A second independent review found the agent still shared a VM with write tokens; every agent job (build, fix, spec, review, qa, investigate) is now split from a fresh publish job that re-checks its output, pentest writes moved to a separate sync job, verify runs in a no-network container, CODEOWNERS self-protected. Remaining risks: ISSUES #46, #48-50.

## Owner decisions 2026-12-08 02:48 IST — done (ADR-038, ADR-039 built and committed 05:xx IST; review agent no longer holds an App token)

1. ADR-038: add `security_events: read`, `vulnerability_alerts: read`, `variables: write`, `pages: write`, `workflows: write` to `factory-dev/github-app/manifest.json` and `permissions.md` (lane per permission; manifest test). No `administration`. Request each only in the job that needs it (sensors/scan import; dashboard stop; setup Pages; sync-engine). Setup: Pages via App; ruleset stays optional-token or manual. sync-engine: App token with workflows write instead of ENGINE_SYNC_TOKEN (keep the secret as fallback). Changelog under "Permission changes"; close ISSUES #25, #43 partly.
2. ADR-039: engine fetch step in packaged workflows mints a `contents: read` App token for the engine repo (fallback github.token for public); close #44. Setup/docs recommend a custom dashboard domain (warn, not fail); #45 → documented. `pentest.engine` default `pentagi`; update docs/README/template; close ADR-013.
3. Then: re-run all tests per file, commit in pieces, update ISSUES/PROGRESS, morning summary at 9:00.

## Phase log

Newest first. One entry per finished phase: what was built, exit-test evidence, decisions made (ADR numbers), issues opened.

### Phase 7 — 2026-12-08 (offline parts)

- **Built:** `package.py` (engine + template trees, ADR-028 rewrites, engine fetched into `.factory-engine` at run time, deterministic, self-check); `release-engine` (tag-driven, check.sh, tarballs, SHA256SUMS, build attestations, optional deploy-key pushes); `sync-engine` upgrade PRs (checksum, safe extract, breaking/permission flags); `e2e` skeleton; `CHANGELOG.md`; `FACTORY_STOP` guard on every engine workflow with a test that enforces it; `factory-setup` (labels, factory-data, Pages, specs ruleset, secret names, draft factory.yml PR — never writes main); `onboard` readiness bundle (gitleaks blocks); sign-in helper (Worker + Lambda); dashboard v4 (GitHub sign-in, setup, settings via PR, engine version, stop/resume).
- **Checks:** Python suite per file all OK; 348 engine Node, 12 helper, 133 dashboard tests; configs and workflows valid.
- **Security review (independent, read-only):** critical — App private key and Jira token in job env reachable by agent-run code; high — engine actions loaded from the agent-writable workspace; high — verify runs PR code in the job with tokens; medium — intake labels/types unfiltered and body meta trusted; medium — pentest approver team taken from the file being approved; medium — DNS and GitHub hosts open through the egress lock; low — id-token on agent jobs, unsigned upgrade trust, shared github.io origin. All fixed: secrets only in token steps and allowlisted runner env; engine staged to $RUNNER_TEMP before agent steps; verify split into prepare/test (no tokens)/report; intake allowlist and bot-only meta; approver team from factory.yml + CODEOWNERS; DNS closed and hosts pinned in the egress lock; release attestations checked on upgrade.
- **Not done (owner/pilot):** autonomy ladder (merge bundle, track record), fresh install on a second org, pilot.

### Phase 6 — 2026-12-07

- **Built:** release gate 3 (`apps[].release`: verified items wait in `ready-to-release`; `engine-release` builds notes, waits on the client's GitHub environment, tags or dispatches the client's deploy, writes `factory-data/releases`); runbooks (`ops.runbooks`, environment-approved, configured inputs only); read-only `investigate` bundle (`/factory investigate` or `incident` label; suggests only configured runbooks); weekly `report` (seven success metrics with numerators/denominators, pinned issue, optional Slack); evidence export (zip + sha256 manifest); Jira intake via `repository_dispatch` and status comments back; dashboard v3 (Deployments with release/approvals/runbooks, report tiles, activity export).
- **Checks:** `check.sh` passes (Python, engine Node, 109 dashboard tests; schemas; workflows parse).
- **Review fixes:** the app sub-schema had been silently ignored (`$ref` beside `properties` in draft-07) — app fields are now validated, which caught a stale example; slop-guard allow on a test token.
- **Deferred:** Argo CD/Grafana/PagerDuty/Sentry sync and drills (ADR-036).
- **Exit test:** not run — ISSUES #36.

### Phase 5 — 2026-12-07

- **Built:** `check-authorization` (front-matter authorization file; window, https/private targets inside `pentest.scope.hosts`, approval by a member of `approved_by` on the merged PR's final commit, author excluded, placeholders refused; fails closed); `egress-lock`/`egress-report` (iptables chain allowing only authorized targets, model endpoint, DNS and runner control; drops logged and counted; any drop → needs-human); `pentest` bundle with `strix`, `pentagi` and `fake` adapters (PoC-or-drop, host scope filter, header redaction, §25 fingerprints); pentest sync (own index `factory-data/pentest/index.json`, `poc.json` per finding, never auto-closed by full runs); `engine-pentest` (manual dispatch only; full/targeted/rerun); `poc_check` (PoC becomes a repo test that fails before and passes after, never calling the live target); reconcile reruns the PoC after release (close if not exploitable, reopen to a person if it still works); dashboard Pen test page.
- **Checks:** `check.sh` passes: 312 Python, 239 engine Node, 94 dashboard tests; workflows parse.
- **Decisions:** ADR-035. ADR-013 (default engine) stays open until the pilot compares both engines.
- **Exit test:** not run — ISSUES #31.

### Phase 4b — 2026-12-07

- **Built:** hourly `engine-sensors` (opt-in per app via `apps[].sensors`): Dependabot/code-scanning alerts through the vuln-scan index and issue rules; failed default-branch runs → one `type:bug` issue per repo and workflow, closed when passing again if no factory PR exists; `source:sensor` label; intake skips missing-field checks for sensor issues and starts fixes only at `open-prs` or higher autonomy (watch/propose stop at intake); scan- and sensor-opened issues dispatch intake (bot-opened issues don't trigger it otherwise); `## Proof` section on every factory PR built from each check's `PROOF:` line plus review verdict and verify result; receipts written per leg to `factory-data`; proof chip on the board and proof panel on the work item.
- **Checks:** `check.sh` passes: 240 Python, 216 engine Node, 85 dashboard tests; 38 workflow files parse.
- **Review fixes:** receipts actually written (the proof link would have 404'd); scan-opened issues now start intake; dashboard labels copy synced (owner approved).
- **Decisions:** ADR-034 (sensors poll hourly, no webhooks).
- **Exit test:** not run — ISSUES #28.

### Phase 4 — 2026-12-07

- **Built:** `runners.<lane>` labels (default `ubuntu-latest`) and a self-hosted runner guide; `vuln-scan` script bundle (Semgrep, OSV-Scanner, Gitleaks, Trivy config → normalised, fingerprinted findings; secrets redacted; severities never downgraded; pinned tool installs checked against checksums); findings index on `factory-data` with one `type:vuln` issue per finding (per package for SCA), closed when a rescan no longer reports it; `engine-scan` nightly and after release (reconcile dispatches it); `sec-fix` bundle (rescan with vuln-scan's own scan and fingerprints proves the fix; rejects suppressions and major bumps); `engine-fix` picks bugfix vs sec-fix by type; holdout `verify` (check run `factory/verify`, failing test names only, no tokens in the test step); `qa` bundle and `/factory qa`; dashboard Security and QA views.
- **Checks:** `check.sh` passes: 233 Python tests, engine and dashboard Node tests (80 dashboard), configs valid, workflows parse. actionlint/zizmor not run.
- **Review fixes:** rescan reuses vuln-scan's `scan.sh`/`main.py` (scanner settings had drifted); `engine-fix` uses the shared installer; Pages config carries `holdout_repo`.
- **Decisions:** ADR-033.
- **Exit test:** not run — ISSUES #22.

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
