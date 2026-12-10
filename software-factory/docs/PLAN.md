# Plan

> **Round 4 (December 2026):** phases 0–7 below are built offline (see `build/PROGRESS.md`). The current plan is [build/PLAN-ROUND4.md](../../build/PLAN-ROUND4.md) (T0–T7), which removes the GitHub App. The Phase 0 App spike is dropped.

A phased build plan. Each phase ends with something that works end-to-end and an **exit test** — a measurable check that decides whether to move on. Durations assume one person working part-time with AI help; adjust to reality.

---

## Overview

```mermaid
gantt
    title Software Factory build plan (indicative)
    dateFormat  YYYY-MM-DD
    axisFormat  %b %d
    section Foundation
    Phase 0 Skeleton & decisions        :p0, 2026-12-01, 7d
    section Feature loop
    Phase 1 Intake + spec               :p1, after p0, 14d
    Phase 2 Build single repo + UI read :p2, after p1, 21d
    Phase 3 Multi-repo + App + reconciler :p3, after p2, 14d
    section Security loop
    Phase 4 Vuln-scan + sec-fix         :p4, after p3, 14d
    Phase 4b Sensors                    :p4b, after p4, 14d
    Phase 5 Pentest sandbox             :p5, after p4b, 21d
    section Ship
    Phase 6 Release + UI actions + report :p6, after p5, 14d
    Phase 7 Package + first pilot       :p7, after p6, 21d
```

```mermaid
flowchart LR
    P0["0 Skeleton"] --> P1["1 Intake + Spec"] --> P2["2 Build (1 repo)"] --> P3["3 Multi-repo"]
    P3 --> P4["4 Vuln-scan + fix"] --> P4b["4b Sensors"] --> P5["5 Pentest"] --> P6["6 Release + UI"] --> P7["7 Package + pilot"]
```

---

## Phase 0 — Skeleton and decisions (1 week)

**Goal:** one repo that holds everything, with the shape of the final system.

- [x] Fill in the `factory-dev/` skeleton: `engine/`, `dashboard/`, `github-app/`, `template/` (ADR-026; each folder's README says what goes there). Split later (Phase 7).
- [x] Path-filtered CI per folder (engine and template now; dashboard and github-app when they have code) (`ci-engine`, `ci-dashboard`, `ci-github-app`, `ci-template`) and branch protection on `main` ([RELEASE.md](RELEASE.md) §2).
- [x] Write `schemas/factory.schema.json` and a minimal `factory.yml` for one test app.
- [x] Choose a test app: something small you own, plus OWASP Juice Shop for security work. (Provisional: Juice Shop; add a small owned app.)
- [x] Create stage labels and issue templates (`feature.yml`, `bug.yml`).
- [x] Implement `load-config` and `set-status` actions.
- [x] Engine CI: `actionlint`, `zizmor`, schema validation.
- [x] Decide ADR-015 (first bundle to sell) provisionally.
- [ ] ~~Spike: create an App from the manifest, convert the code from a browser page, and sign in with a user token through a test helper. Confirms the setup wizard and ADR-019 assumptions.~~ Superseded by ADR-040 and ADR-041: dropped.

**Exit test:** opening an issue produces a status comment and correct labels via a no-op intake workflow.

---

## Phase 1 — Intake + spec (2 weeks)

**Goal:** a request becomes an approved spec through a PR.

- [x] `bundle-runner` v0: load bundle, run Claude Code headless, validate `result.json`, enforce timeout/turns.
- [x] `intake` bundle: parse forms, classify type/tier, dedupe.
- [x] `spec` bundle: spec.md + slices.json; spec lint check.
- [x] Spec PR creation, `CODEOWNERS` on `specs/**`, branch protection. (Branch protection is applied by the `setup` workflow in Phase 7; set it by hand for the pilot.)
- [x] `/factory spec` comment command (permission-checked).
- [x] Model via Bedrock with OIDC (or API key for dev). (API key now: `ANTHROPIC_API_KEY` secret; Bedrock OIDC when a client needs it.)

**Exit test:** 10 real requests → 10 spec PRs; at least 7 merged with only minor edits. Record time-to-spec and cost per spec.

---

## Phase 2 — Build in a single repo + read-only UI (3 weeks)

**Goal:** an approved spec becomes a reviewed PR with tests.

- [x] `dev` bundle: slice loop, tests first, build/test/lint commands from config.
- [x] `slop-guard` deterministic rules (swallowed exceptions, loosened types, test tampering, size).
- [x] Spec-merge trigger → build; `/factory revise` on review comments.
- [x] `bugfix` bundle (repro-first).
- [x] Dashboard v0 (read-only): board, work item overview, spec viewer, PR status. Token-paste sign-in (removed by ADR-041: the dashboard reads a snapshot and holds no token). (DASHBOARD.md §12)
- [x] Budgets enforced from `result.json` metrics.

**Exit test:** on your own repo, over 15 work items: merge rate ≥ 50%, median rework measured and written down, zero slop-guard bypasses merged, bugfix produces a failing-then-passing test in ≥ 70% of reproducible bugs.

---

## Phase 3 — Multi-repo, GitHub App, reconciler (2 weeks)

**Goal:** one work item can change several repos; the factory tracks merges without app-repo changes.

- [x] GitHub App manifest; per-job scoped tokens with `actions/create-github-app-token`.
- [x] `checkout-targets` for N repos; one PR per repo; sibling-PR links; draft-until-all-green rule.
- [x] `reconcile` workflow (10-minute schedule + Refresh).
- [x] Staging version detection via `version_url`.
- [x] Stuck-item detection → `needs-human`.
- [x] `review` bundle (different vendor) on every factory PR; receipts per change; activity log on `factory-data`.
- [x] Dashboard v1 (gates): new request, generate/regenerate spec, spec comment/edit/approve/merge, revise, app PR approve/merge, runs tab, refresh.

**Exit test:** a feature spanning 2–3 repos goes from spec to all PRs merged and `stage:deploying` with no manual state changes.

---

## Phase 4 — Vuln-scan + sec-fix (2 weeks)

**Goal:** the security loop works end-to-end on scanners.

- [x] Self-hosted `factory-verify` runner (CodeBuild-hosted or ARC).
- [x] `vuln-scan` bundle: CodeQL/Semgrep, OSV-Scanner, Gitleaks, Trivy; SARIF merge; fingerprints; Dependabot/CodeQL import.
- [x] `sec-fix` bundle; rescan-after-deploy closes findings automatically.
- [x] Findings index on `factory-data` branch.
- [x] Holdout repo + `verify` running hidden tests; `qa` bundle drafting starter tests.
- [x] Dashboard v2 (part 1): App · Security (findings, reachability, SBOM, triage) and App · QA.

**Exit test:** on Juice Shop + your app: every high/critical dependency finding gets a fix PR; ≥ 60% merged without human code changes; time-to-fix recorded.

---

## Phase 5 — Pen-test sandbox (3 weeks)

**Goal:** safe, authorised, proof-only pen testing of staging.

- [x] Ephemeral `factory-pentest` runner with egress allowlist (scope + model endpoint).
- [x] `security/pentest-authorization.md` format + validation.
- [x] `pentest` bundle with pluggable engine; run Strix and PentAGI side by side (ADR-013).
- [x] PoC → regression test path in `sec-fix`; re-run PoC after deploy.
- [x] Full command/traffic logs as artifacts.
- [x] Dashboard v2 (part 2): pen-test start/stop, authorization form and status.

**Exit test:** against Juice Shop: confirmed findings with working PoC, false-positive rate < 10%, zero out-of-scope requests (verified from egress logs). Pick the default engine.

---

## Phase 6 — Release, UI actions, reporting (2 weeks)

**Goal:** the full lifecycle, operable from the dashboard.

- [x] `release` bundle: notes, environment `production` approval, trigger app deploy (tag or dispatch).
- [ ] (partial: `factory-ops` runbooks + `investigate` done; ops-sync and drills deferred, ADR-036) Ops runner: `factory-ops-sync` (Argo CD, Grafana, PagerDuty, Sentry), `factory-ops` with environment `production-ops`, `factory-drills`, `investigate` bundle.
- [x] `factory-evidence` audit export.
- [x] Dashboard v3: App · Deployments (releases, canary, incidents, production actions), Home results, Activity + export.
- [x] `report` bundle: weekly metrics JSON + summary comment/Slack.
- [x] Jira intake via automation + `repository_dispatch`; status comments back to Jira.

**Exit test:** one feature and one security finding each go from intake to production with all three human gates, entirely from the UI, with metrics showing up in the weekly report.

---

## Phase 7 — Package and first pilot (3 weeks)

**Goal:** someone other than you can install and run it.

- [x] Split into `factory-engine` (engine + dashboard + github-app) and `factory-template` (template).
- [x] Release pipeline and SOPs from [RELEASE.md](RELEASE.md): changelog, signed tagged release, dashboard build and App files as artifacts, template sync, nightly `e2e` in a test org, hotfix/rollback and permission-change procedures rehearsed once.
- [ ] Engine mirror + `sync-engine` upgrade PRs; signed releases; actions pinned by SHA.
- [x] `factory-setup` workflow: labels, branch protection on `specs/**`, Pages, draft `factory.yml` by scanning repos.
- [ ] Autonomy ladder: Watch/Propose modes, track record, control-change PRs, rulesets (checks without bypass; review with App bypass), `merge` bundle, spot checks, escalation to backup signers.
- [x] Stop the line (`FACTORY_STOP`).
- [ ] `onboard` bundle + Add application wizard.
- [ ] Dashboard v4: ~~"Sign in with the factory App" + sign-in helper (`factory-auth-helper`), setup wizard (App creation, secrets, setup run)~~ superseded by ADR-041 (no sign-in, no wizard; the Setup page shows the latest `factory-setup` run); settings editor via config PRs, secrets, people & roles, engine updates (now links to GitHub's own pages).
- [ ] [CLIENT-SETUP.md](CLIENT-SETUP.md) verified by a fresh install on a second GitHub org.
- [x] (review done 2026-12-08; fixes in progress) Security review of the engine (threat model in ARCHITECTURE.md §13).
- [ ] Pilot with one team: 1 week shadow, 3 weeks live.

**Exit test:** a pilot team installs in under one day **using only the setup guide and the `factory-setup` workflow** (originally "only the setup wizard"; the wizard was removed by ADR-041), runs for 4 weeks, and the weekly report shows merge rate ≥ 50% and at least one security finding fixed end-to-end. The team says they would keep using it.

---

## Phase 4b — Sensors: the factory starts its own work (2 weeks)

See [SELF-RUNNING.md](SELF-RUNNING.md). Dependabot and code-scanning alerts, failed runs on the default branch, new issues and a nightly check create work orders automatically. Start with CVE in, verified fix out.

**Exit test:** a new critical alert becomes an order, a fix PR and a proof bundle with no human starting it.

---

## Before and alongside the build

| Track | Action | When |
|---|---|---|
| Customer discovery | Interview 5+ engineering/security leads with the ADR-014 question | Phases 0–2 |
| Benchmarks | Backtest: replay 20 closed issues/CVEs, compare factory output to what shipped | Phase 4 |
| Legal | Licences of every bundled tool (Apache/MIT fine; avoid AGPL in distributed parts); pen-test authorization template reviewed | Phase 5 |
| Pricing | Pick model from ADR-014 using interview results | Phase 6 |
| Content | Public docs site on Pages + Juice Shop demo report (no real client data) | Phase 7 |

---

## Success metrics (track from Phase 2)

| Metric | Pilot target |
|---|---|
| Spec acceptance (merged with minor edits) | ≥ 70% |
| Factory PR merge rate | ≥ 50% |
| Rework rate (human-changed lines / factory lines) | ≤ 30% and falling |
| Revert rate within 30 days | ≤ 5% |
| Median time to fix high/critical vuln | < 3 days |
| Slop-guard hits per 1,000 lines | Falling week over week |
| Cost per merged item | Known and below the engineer-hour equivalent |

---

## Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Model output quality drifts or regresses | Low merge rate, rework | Bundle golden tests; pin model IDs; metrics alerts; planner/worker split |
| Codebase quality erodes over months (the "lights-off" failure) | Client churn | Humans review all code; slop-guard; revert-rate tracking; tier-2 design reviews |
| Prompt injection through issues or code | Unsafe changes | No write tokens in agent; runner policy checks; human gates |
| Pen test causes damage or hits wrong target | Legal/reputational | Authorization file, egress allowlist, non-destructive defaults, ephemeral runners, logs |
| Platforms ship similar features (GitHub, AWS, Snyk) | Commoditisation | Differentiate on end-to-end loop, governance, audit, BYO model, measured outcomes |
| Setup too heavy for clients | Slow adoption | One-org setup workflow, draft config generation, shadow mode, paid onboarding |
| Cost overruns from long agent runs | Unhappy clients | Per-run and monthly budgets; tiers; cheaper worker model |
| Scope creep in the build | Never ships | Phase exit tests; nothing from "not in v1" list until after the pilot |

---

## Definition of done for v1

- All seven phases' exit tests passed.
- A second organisation installed it from the docs alone.
- Nothing passes review on its own unless a person approved that kind of work for that app; no production pen testing; no client data outside the client's org.
- Weekly report proves value with real numbers.
