# UI feature map: the prototype → the GitHub Pages dashboard

This document takes **every feature in the clickable prototype** (`lumen-factory-ui/`) and says exactly how the GitHub-native factory delivers it from the Pages dashboard: where the data comes from, what the button does, and which GitHub mechanism enforces it.

> **Round 4 (ADR-041):** the dashboard holds no token and calls no API. Where this map says **Native**, read it as: the dashboard shows the data from the published snapshot, and the action is a handoff to GitHub (a link, a copied `/factory` command, or a prefilled issue form). The full old-to-new action list is in [DASHBOARD.md section 6](DASHBOARD.md#6-actions-handoff-links). The sign-in helper and setup wizard are retired (`archive/`).

Screen-by-screen behaviour is in [DASHBOARD.md](DASHBOARD.md). The new backend pieces this map needs (autonomy ladder, hidden tests, deployments, connections, stop switch, receipts) are in [ARCHITECTURE.md §19](ARCHITECTURE.md#19-governance-and-operations-features).

## How each feature is delivered

| Mark | Meaning |
|---|---|
| **Native** | Shown from the snapshot; the action is a link to the GitHub page that does it (ADR-041) |
| **Workflow** | A link to the workflow's Run workflow page, or a `/factory` command, starts a factory workflow; the agents do the work |
| **Runner** | Needs a self-hosted runner inside the client's network (Argo CD, Kubernetes, Grafana, Sentry, PagerDuty, internal scanners). A workflow on that runner reads or acts on the tool and writes a snapshot to the `factory-data` branch, which the dashboard reads |
| **Helper** | Retired with the sign-in helper; now needs the `/factory` command workflow (`engine-command.yml`) |
| **Later** | Designed, but not in v1 |

Nothing in this list needs a server or database of our own.

---

## 1. Home (`index.html`)

| Feature | Delivery | How |
|---|---|---|
| Header counts: applications, agents working, gates waiting | Native | Apps from `factory.yml`; running factory workflow runs; open gate items from issues/PRs |
| **Waiting for you** list (spec approvals, control changes, spot checks) | Native | Capability map (DASHBOARD §3.2) filters open gate items to ones the person can sign |
| **Lines** table: per app, count of items at each station and gate (In, Spec, Gate, Build, Verify, Gate, Stage, Gate, Prod) | Native | Stage labels on work items, grouped by `app:*` label |
| Per-app **Mode** (Watch / Propose / Open PRs / Pass on its own) | Native | `apps[].autonomy.mode` in `factory.yml` |
| Shipped in 7 days | Native | Items reaching `stage:released` (metrics JSON) |
| Results since a date: findings fixed, time to fix a high, Jira issues closed, engineer hours saved, revert rate vs team's own rate, spend and cost per change | Workflow | `report` bundle computes into `factory-data/metrics/`; team's own revert rate from non-factory PRs in the same repos |
| **Export** results | Native | CSV/PDF from the metrics JSON in the browser |
| Guarantees panel (approved by a named person or by a person-set rule; scanned, hidden-tested, signed; receipt) | Native | Static text backed by §19 receipts |

## 2. Assigned to me (`approvals.html`)

| Feature | Delivery | How |
|---|---|---|
| All gates where I am the named signer, across apps | Native | Gate items filtered by my teams / CODEOWNERS / environment reviewer status |
| Grouped by application; "nothing waiting on X" | Native | |
| Side panel: signed so far, waiting for, touches (critical paths), estimate (tasks, lines, cost range), proposal, other-model review | Native | Spec PR reviews; `spec.md` sections; spec bundle's `estimate` and `model_review` in metadata |
| **Approve spec / Request changes / Reject / Comment** | Native | PR review `APPROVE` + merge; `REQUEST_CHANGES` + dispatch `factory-spec`; close PR; PR comment |
| Spot-check items ("PR 2280 passed on its own, 1 in 10") | Workflow | Reconciler samples auto-passed PRs into `type:spot-check` items (§19.1) |
| Control-change items ("let low-risk bug fixes pass on their own") | Native | A config PR on `factory.yml` that requires the named approvers (§19.1) |
| "You can also approve in GitHub and Slack" | Native / **Later** | GitHub review requests and the GitHub mobile app work today. One-click approve inside Slack needs an endpoint → **Helper** extension, v2 |

## 3. Applications (`apps.html`)

| Feature | Delivery | How |
|---|---|---|
| List of apps with team, criticality, connected tools, gates waiting, status, shipped in 7 days | Native | `factory.yml` apps + connection health (`factory-data/connections.json`) + open items |
| Filters: All, Critical, Setting up | Native | `criticality`, `status: onboarding` in config |
| Status badges (vulnerabilities, low coverage, canary, incident, setup blocked) | Native | Findings index, QA snapshot, deployments snapshot, onboarding report |
| **Add application** | Workflow | Today: a `factory.yml` pull request plus the `factory-onboard` readiness report; the wizard (§14) is the longer-term design (DASHBOARD.md §5.5) |

## 4. App · Line (`app-overview.html`)

| Feature | Delivery | How |
|---|---|---|
| Board of stations: Intake → Spec → Spec approval → Build → Verify → Code review → Staging → Release → Production, with "agents work" vs "a person signs off" columns | Native | Stage labels per item; gates are the person columns |
| Card details: source (Jira, Sentry, scans), age, event volume, questions asked, reviewer count, step x of y, hidden tests x of y, "back to build" | Native | Status-comment metadata written by each stage; build progress from the run's check-run (§12 below) |
| "4 passed on their own today" | Native | Auto-pass count from metrics |
| Staging (Argo CD synced, health) and Production (canary %, error rate) cards | Runner | `deployments` snapshot (§19.4) |
| All pull requests: path through the line, who signed off, cost | Native | PR list + receipts |
| Time waiting at gates (7 days, per gate) | Workflow | `report` bundle |
| Summary: changes shipped, how many passed review on their own | Workflow | `report` bundle |

## 5. App · Work (`app-work.html`)

| Feature | Delivery | How |
|---|---|---|
| All work items with key, title, source, station, status, cost | Native | Factory issues (GraphQL) |
| Tabs: Open, Waiting for people, Shipped | Native | Label filters |
| Source filter: Jira, Sentry, Scanners, Renovate | Native | `source:*` label set by intake |
| "PAY synced 40s ago" + **Sync** | Workflow | Dispatch `factory-intake` with `sync: jira` (pull mode, in addition to Jira automation push) |
| Sentry issues become bug work | Runner | `intake` sync job on a runner (or Sentry's alert webhook → `repository_dispatch` if Sentry can reach GitHub) |
| Renovate / Dependabot PRs become work | Workflow | Reconciler imports bot PRs in app repos as `type:dependency` items |
| "Hidden instruction removed" | Workflow | Intake sanitiser (§19.7) records removals on the item |
| Linked incident (INC-2211) | Runner | PagerDuty sync (§19.4) links incidents to items |

## 6. App · Approvals (`app-approvals.html`)

| Feature | Delivery | How |
|---|---|---|
| Open gate requests: gate, change, signer, waiting time | Native | |
| Decided today: approved, sent back, released, spot check passed, with who and when | Native | PR reviews, merges, deployment approvals, spot-check closures |
| "Signers get each request in #channel on Slack and as a GitHub review request" | Native + Workflow | GitHub review request = native; Slack message = notification step in workflows |
| Who signs on this app, per gate, with average wait | Native | `apps[].gates` in config; averages from metrics |
| Second signer on critical code | Native | CODEOWNERS with a second team on critical paths + ruleset requiring 2 approvals (§19.2) |
| **Escalation**: after N working hours, goes to the backup signer; nothing auto-approves on timeout | Workflow | Reconciler re-requests review from `backup` team after `escalate_after` working hours; never approves |
| Production action gate (SRE on call, from PagerDuty) | Runner | Environment `production-ops` reviewers; on-call resolved from PagerDuty by the ops sync (§19.4) |

## 7. App · Pull requests (`app-prs.html`)

| Feature | Delivery | How |
|---|---|---|
| Banner for blocked PRs ("agent deleted the assertion instead") | Workflow | slop-guard result → `blocked` status on the item |
| Tabs: Open, Merged, Spot checks | Native | |
| Per-PR: kind, progress across spec · build · verify · review · staging · release, now, cost, size | Native | Metadata + PR stats |
| Side panel "Why it stopped here" (rules that applied, e.g. critical code needs 2) | Native | Policy evaluation result stored in the receipt (§19.1) |
| Signed so far / still needed | Native | PR reviews vs ruleset requirements |
| Reviewer model comment (different vendor) | Workflow | `review` bundle runs with `models.reviewer` from another vendor (§19.6) |
| **Receipt**: signed build hash, asked for (spec approver), written by (model, where), reviewed by, tests incl. hidden, scans, what the agent could reach, cost vs cap | Workflow | Receipt JSON + build attestation (§19.5), rendered by the dashboard |
| Diff view | Native | PR files API |
| **Approve / Request changes / Open in GitHub** | Native | |
| "Will pass on its own" explanation + **Hold for review** | Native | Shows the auto-pass rule; Hold = label `hold-for-review`, which the auto-pass step respects |
| **Instruction for the agent** + **Send back** | Native + Workflow | Review comment, then dispatch `factory-build` `mode: revise` with the instruction |
| **Quarantine test** | Workflow | Dispatch `factory-fix` `mode: quarantine-test` (opens a PR that marks the test as quarantined, with a tracking item) |

## 8. App · Runs (`app-runs.html`)

| Feature | Delivery | How |
|---|---|---|
| Live run header: station, running time, cost vs cap | Native | Workflow run + cost from the run's check-run summary |
| Agent harness and branch | Native | Receipt/metadata |
| **Step-by-step log** (read, find, edit, test, check, commit) | Native | The bundle runner publishes progress as a **check run** on the branch, updated every step (title, summary, step list). The dashboard polls the check run, not raw logs |
| Changes tab (diff so far) | Native | Compare API on the factory branch |
| Goal and done-when | Native | From spec / bug item |
| Steps so far, including model escalation ("cheap model failed, switched to stronger") | Workflow | Runner records model switches in the check run (§19.6) |
| Access for this run: can push branch X, token expires in N min, network, secrets: none | Native | Runner writes its token scope, expiry and network policy into the check run |
| **Pause** | Native | Sets label `paused` on the item; the runner checks between steps and exits cleanly, keeping the branch |
| **Take over** | Native | Label `needs-human` + shows the branch checkout command; the factory stops pushing |
| **Stop run** | Native | Cancel workflow run |

## 9. App · QA (`app-qa.html`)

| Feature | Delivery | How |
|---|---|---|
| Tests in repo (+ this month), coverage, flaky count, quarantined count | Workflow | `verify` publishes test reports → `factory-data/qa/<app>.json` |
| **Hidden tests** count; "agents never see these" | Workflow | Separate private **holdout repo**; agent jobs never get a token for it (§19.3) |
| Bugs caught by hidden tests (30 days) | Workflow | Verify records hidden-test failures per item |
| Banner: "PAY-409 went back to build — hidden test expected 1,500, got 150,000" | Workflow | Verify failure → item back to build with the failing assertion (shown only to people, never to the agent) |
| Hidden test suites: suite, tests, owner, passing %, bugs caught | Native | Suites are folders in the holdout repo with an `owners` field; stats from QA snapshot |
| **Add test** | Native | Opens a PR in the holdout repo (QA team only — they have access, agents don't) |
| Coverage of critical code paths | Workflow | Coverage report filtered by `critical_paths` |
| Flaky tests with failure rate and status | Workflow | Verify tracks per-test pass/fail history in the QA snapshot |
| Starter hidden tests drafted for QA to review | Workflow | `qa` bundle drafts tests into a PR on the holdout repo, run by a job that cannot push to app repos |

## 10. App · Security (`app-security.html`)

| Feature | Delivery | How |
|---|---|---|
| KPIs: open (by severity), confirmed exploitable, fix PRs waiting, fixed in 30 days, time to fix a high (vs before) | Workflow | Findings index + metrics |
| Tabs: Open, Fixed, Accepted risk | Native | Finding item labels |
| Findings table: severity, title, location, found by, **confirmed** (exploit reproduced / not reachable / false positive), fix PR status | Workflow | `vuln-scan` triage adds `reachability` and `confirmed` (exploit test or pentest PoC) |
| "Unreachable code is ranked last" | Workflow | Sort by reachability |
| **Scan now** | Workflow | Dispatch `factory-verify` `scope: app` |
| **Download SBOM** | Workflow | Verify generates SBOM (Syft/Trivy) as an artifact + GitHub dependency graph SBOM export (`GET /repos/{o}/{r}/dependency-graph/sbom`) |
| Accept risk / dismiss false positive | Native | Labels + reason comment, with expiry |
| Scanners for this app with last run and token expiry warnings | Runner/Workflow | `connections.json` from the self-test workflow |
| Rules: what blocks a merge, what agents fix, what is always reviewed | Native | `apps[].security_rules` in config, enforced by verify + rulesets |
| Agent safety: hidden instructions removed, access requests refused | Workflow | Intake sanitiser + runner denials logged to the activity log (§19.5) |

## 11. App · Deployments (`app-platform.html`)

| Feature | Delivery | How |
|---|---|---|
| Release waiting banner + **Review release** | Native | Pending deployment on environment `production` |
| Argo CD applications: cluster, version, sync, health, deployed when, preview apps | Runner | `ops-sync` workflow on a runner reads Argo CD API → `factory-data/deployments/<app>.json` every few minutes |
| Canary progress: % of traffic, next step, analysis metrics vs limits (5xx, p99, auth success) measured by Grafana | Runner | Same sync reads Argo Rollouts status and the Grafana queries named in config |
| **Pause / Roll back** canary | Runner | Dispatch `factory-ops` (`action: pause|rollback`) — job runs on the ops runner, uses environment `production-ops` (required reviewers = on-call SRE / release manager) |
| Incidents with agent analysis and suggested action (**Switch to backup acquirer**), evidence | Runner | PagerDuty sync links incidents; `investigate` bundle (read-only access to logs/metrics) writes the analysis; suggested actions are **runbook actions** that go through `factory-ops` with approval |
| Production actions table: action, who may do it (agent / SRE / never), last drill | Native + Runner | `apps[].ops.actions` in config; drills are scheduled `factory-ops` runs against staging, results in the snapshot |
| "Delete data or backups: Never — blocked in AWS" | Native | Displayed from config; enforced by the client's IAM (the runner role has no such permissions) |

## 12. App · Connections (`app-connections.html`)

| Feature | Delivery | How |
|---|---|---|
| List of tools scoped to this app: GitHub, Jira, Argo CD (staging/prod), Kubernetes, Trivy, Snyk, SonarQube, Sentry, Grafana, PagerDuty, AWS, LaunchDarkly | Native | `apps[].connections` in `factory.yml` |
| "Factory may" per tool (push factory/* branches; read; open PRs to deploy repo; read only) | Native | Shown from config; enforced by the credential each connection uses (§19.4) |
| Status: connected, synced N ago, healthy, rolling out, token expires in N days | Runner/Workflow | `factory-selftest` (scheduled) tests each connection → `connections.json` |
| **Connect a tool / Edit / Renew** | Native | Config PR for non-secret settings + encrypted secret write for credentials |
| Feature flags (create flags; turning on needs release gate) | Runner | `release` bundle calls LaunchDarkly through the ops runner; flag-on is a release-gated action |

## 13. App · Controls (`app-policy.html`)

| Feature | Delivery | How |
|---|---|---|
| **Autonomy steps**: Watch → Propose → Open PRs → Pass review on its own, current step, history | Native | `apps[].autonomy` in config (§19.1) |
| "Changing this needs Priya and AppSec" | Native | CODEOWNERS on `factory.yml` per app section → config PRs need those approvers |
| **Access on this app**: can / cannot lists | Native | From config; enforced by token narrowing, sandbox network policy, secret scrubbing (§19.4, §19.7) |
| Gates on this line: gate, signer, exceptions ("every change stops here, except…"), average wait, **Add gate / Edit** | Native | `apps[].gates` config PR; enforced by rulesets + environments |
| Passing code review on its own: after N clean changes; revert or deleted test resets the count | Workflow | Track record per kind of work, kept by the reconciler (§19.1) |
| Kind-of-work table: normal vs critical code, record (clean count / target) | Native | `factory-data/track-record/<app>.json` |
| Critical code paths (**Edit**) | Native | `apps[].critical_paths` config PR (also generates CODEOWNERS lines) |
| Spot-check rates per kind; waiting; pass rate over 90 days | Native | Config + metrics |

## 14. Add application (`onboard.html`)

| Feature | Delivery | How |
|---|---|---|
| Step 1 Application: name, team, owner, criticality | Native | Writes a draft `apps[]` entry on branch `onboard/<app>` |
| Step 2 Connect tools: repos, Jira project, Argo CD staging/prod, scanners, Sentry, Grafana dashboard, PagerDuty, AWS account — with "Found" auto-detection | Native + Runner | Repos via App installation list; Jira/Argo/Sentry/PagerDuty discovery by the `factory-onboard` workflow on the ops runner |
| Step 3 Gates: **Strict** or **Standard** preset, signers per gate | Native | Preset fills `gates` and `autonomy` |
| Step 4 **First scan**: tests and coverage, flaky tests, vulnerabilities, **live secrets (blocks start)**, Argo CD deploy/rollback check, starter hidden tests | Workflow | Dispatch `factory-onboard` → readiness report (`factory-data/onboarding/<app>.json`); secrets found → app status `blocked` until rotated |
| "Ask AppSec to rotate" | Native | Creates an item assigned to the security team |
| Step 5 How to start: Watch 30 days (recommended) / Propose / Open PRs; start with findings + dependency updates first | Native | Sets `autonomy.mode` and enabled lanes |
| Draft saved | Native | The onboarding branch/PR is the draft |

## 15. Activity (`governance.html`)

| Feature | Delivery | How |
|---|---|---|
| Every gate decision, agent action and rule change; filters | Native | Activity log (§19.5) |
| "Records can't be edited" | Workflow | Append-only log on a protected branch (no force push, no deletion) + signed entries; GitHub's own audit log as second source |
| **Export for audit**: apps, period, gate decisions and spot checks, test and scan results, build signatures, full agent transcripts | Workflow | Dispatch `factory-evidence` → zip artifact (and optional upload to the client's S3) |

## 16. Settings (`integrations.html`)

| Feature | Delivery | How |
|---|---|---|
| Where your code goes: runs in your AWS account, code kept after a run: none, training: never, secrets agents see: 0 | Native | Static facts from config + runner type (ephemeral self-hosted runners) |
| **Data flow** view | Native | Static page generated from config |
| Accounts apps pick from: the client's own identity (App or service account, if any), Jira site | Native | |
| GitLab app | **Later** | GitHub-native v1 only (ADR-017) |
| **Models**: several vendors, each with a role (specs/features, review by a different vendor, cheap first try self-hosted) | Native | `models` in config (§19.6) |
| Caps per task / per feature, monthly spend | Native | `budgets` |
| **Single sign-on** (Okta) | Native | GitHub Enterprise SAML/OIDC SSO applies on every GitHub page a button opens; the dashboard itself has no sign-in |
| Slack: gate requests to each app's channel | Workflow | Notification step |
| **Company rules** (always on, apply to every app) | Native | `company_rules` in config; app config cannot weaken them (schema + runner check) |
| **Stop the line** (pause every agent in seconds) | Native | Sets repository variable `FACTORY_STOP=1` and cancels running factory runs; every runner step checks the variable (§19.8) |
| Turn it off / uninstall leaves normal PRs and history | Native | Uninstall App; everything else is plain GitHub |
| Deployment options: your cloud / our single-tenant cloud / offline | **Later** | v1 is the client's GitHub + runners; others per ADR-016 |
| Certifications | — | Company facts, not product features |

---

## Summary

| Delivery | Features |
|---|---|
| Native (snapshot + GitHub links) | Most of the screens: boards, lists, approvals, merges, reviews, controls, settings, exports |
| Workflow | Agent work, metrics, receipts, spot checks, evidence export, scans, onboarding scan |
| Runner (inside client network) | Argo CD, canary analysis, Grafana, Kubernetes, PagerDuty, Sentry, ops actions, internal tool discovery |
| Helper | One-click approve inside Slack (v2) |
| Later | GitLab, non-GitHub deployment models |

The prototype's ideas that change the earlier design — **autonomy ladder with auto-pass**, **hidden tests**, **deployments/ops**, **connections**, **stop switch**, **receipts and immutable activity log**, **multi-vendor models** — are designed in [ARCHITECTURE.md §19](ARCHITECTURE.md#19-governance-and-operations-features) and recorded as decisions ADR-020 to ADR-025.
