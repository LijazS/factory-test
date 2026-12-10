# Dashboard (GitHub Pages)

> **Round 4 (December 2026), ADR-041:** the dashboard holds no tokens and calls no API. It reads one published file (`data/snapshot.json`) and every action is a link to GitHub, a copied `/factory` command, or a prefilled form. The sections below describe that dashboard. Screens in section 5 that still say "Settings editor" or "writes" describe the longer-term design; each button there is now the handoff in section 6.

The dashboard is the factory's control room for **looking**: the board, the specs, the pull requests and their checks, runs, findings, releases, settings and the weekly report. Work you do happens on GitHub, one click away, and the dashboard takes you to the right page.

It is a static site on GitHub Pages: no backend, no database, no sign-in. A scheduled workflow (`factory-pages.yml`) reads GitHub with the repository's built-in read-only token, writes `data/snapshot.json` and deploys it with the site. The page reads only that file from its own address.

> Everything here also works without the dashboard (issues, PR reviews, environment approvals, `/factory` comments). The dashboard is the friendly front door, not a dependency.

---

## 0. How you use it, a walkthrough

**One idea to hold on to:** the dashboard shows; GitHub decides. Looking needs no account. Doing anything needs GitHub, so every button opens GitHub.

| | Acts as | Used for | Where the credential lives |
|---|---|---|---|
| **You, on GitHub** | You | Approving, merging, commenting, new requests, releases, stop and resume | Your own GitHub session; the dashboard never sees it |
| **The factory** | The built-in `GITHUB_TOKEN`, or the client App if you chose one (ADR-040) | Everything the agents do, and the snapshot | Inside workflows only |

```mermaid
flowchart LR
    subgraph GH["GitHub"]
        API["GitHub API"]
        WF["factory-pages.yml<br/>every 15 min, after reconcile, on demand"]
        CMD["engine-command.yml<br/>/factory comments"]
    end
    P["Dashboard (static page)<br/>reads data/snapshot.json only"]
    WF -->|"built-in token, read-only"| API
    WF -->|"deploys site + snapshot"| P
    P -->|"link, new tab"| GH
    GH -->|"you click on GitHub"| CMD
    CMD -->|"dispatches existing workflows"| WF
```

### 0.1 First time

1. Set up the factory as in [CLIENT-SETUP.md](CLIENT-SETUP.md). The `factory-pages` workflow comes with the template; run it once (Actions, factory-pages, Run workflow) or wait for the next scheduled run.
2. Open `https://<org>.github.io/<factory-repo>`. The footer shows "Data as of <time>".
3. There is nothing to sign in to. A private repository's Pages site is visible only to people GitHub lets in (a paid plan; ADR-027). Anyone who can open the site sees the snapshot, so it holds no secrets, no tokens, no raw comment text and no agent logs.

### 0.2 Every day

1. Open the dashboard. The board is the picture of the line as of the last snapshot.
2. To act, click the button. Buttons that start the factory copy a command first; the page says "Copied: /factory spec 12, paste it as a comment" and opens the issue or pull request. Paste, send.
3. To see newer data than the page shows, click **Refresh**: it opens the Run workflow page of `factory-pages.yml`. The page reloads itself every minute and shows "Data as of ..." with a warning when the snapshot is older than twice the schedule.

### 0.3 A feature, end to end

| Step | Who | What they click | What happens behind it |
|---|---|---|---|
| 1. Order | Anyone | **New request**, fill in, **Open the form on GitHub** | The issue form opens with the answers prefilled. Press **Submit new issue** |
| 2. Spec | Spec approver | **Generate spec** on the item | Copies `/factory spec <n>`; paste it on the issue. `engine-command.yml` dispatches `factory-spec` |
| 3. Gate 1 | Spec approver | **Review** on the spec PR | GitHub's review page; approve and merge there |
| 4. Build | Factory | (automatic after the spec merges, or `/factory build <n>`) | `factory-build` opens the code PR |
| 5. Gate 2 | Code reviewer | **Review** on the code PR | Approve and merge on GitHub |
| 6. Release | Release approver | **Release** on the Releases page | The Run workflow page of `factory-release.yml`; type the app and issues shown |

---

## 1. Design rules

1. **Static only.** Plain files, no build step, no dependencies. Deployed to each factory repo's Pages by `engine-pages.yml`.
2. **No tokens, no API.** The page requests only same-origin files (`config.json`, `labels.json`, `data/snapshot.json`). The content security policy allows `connect-src 'self'`. Tests fail if `api.github.com`, a token or an `Authorization` header appears in `src/`.
3. **GitHub decides permissions.** Every link goes to a GitHub page that enforces branch protection, CODEOWNERS and environment reviewers. The UI never bypasses anything.
4. **A comment is a command, not an API call.** `/factory <verb> <n>` comments are read by `engine-command.yml` (section 6.2). The comment text never reaches a model or a shell.
5. **Untrusted content is rendered safely.** Titles and findings can contain hostile text. The page builds DOM with text nodes only; markdown is escaped first. The snapshot never carries issue bodies or comment bodies.
6. **Works on a phone.** Every screen is responsive.
7. **Looks and works like the prototype.** [UI-FEATURE-MAP.md](UI-FEATURE-MAP.md) maps every prototype feature to how it is delivered.

---

## 2. Where it lives and how it is deployed

```mermaid
flowchart LR
    subgraph Engine["factory-engine (mirror in client org)"]
        SRC["dashboard/ (plain JS, no build)"]
        SNAP["actions/snapshot/build_snapshot.py"]
    end
    subgraph Factory["acme-factory repo"]
        WF["factory-pages.yml<br/>schedule, workflow_dispatch,<br/>after factory-reconcile"]
        FD["factory-data branch"]
        PG["GitHub Pages site"]
    end
    SRC --> WF
    SNAP --> WF
    FD -->|"read"| WF
    WF -->|"config.json + data/snapshot.json + site"| PG
    U["People's browsers"] -->|"same-origin GET"| PG
```

- `factory-pages.yml` (a caller of `engine-pages.yml`) runs every 15 minutes, on `workflow_dispatch`, after a `factory-reconcile` run completes (`workflow_run`), and when the dashboard files change. Reusable workflows cannot carry their own schedule, so the triggers live in the caller.
- `engine-pages.yml` builds `data/snapshot.json` with the built-in token (contents, issues, pull requests, checks and actions: read), writes `config.json` (owner, repo, title, `snapshot_minutes`: public values, no secrets) and deploys to Pages. The deploy method is unchanged.
- The line being stopped does not stop this workflow: the dashboard keeps publishing so it can show the stop banner.
- Pages for a private repo needs a paid GitHub plan. Hosting per plan: DECISIONS.md, ADR-027.

---

## 3. The snapshot, and what it cannot see

`data/snapshot.json` (contract and schema: CONTRACTS.md, `factory-dev/engine/schemas/snapshot.schema.json`) holds: work items with stage, app, tier, proof chip and linked pull requests; open factory pull requests with check status; latest runs and runs waiting for approval; findings and pen test summaries; releases; the latest weekly report (read generically, so a new metric becomes a tile); the receipts index; autonomy and settings from `factory.yml`; the `FACTORY_STOP` state; and `generated_at`.

It never holds secrets, tokens, raw comment bodies or agent logs.

- **Stale data.** The page shows "Data as of <time>". Older than twice the schedule (30 minutes by default) it adds a warning and the Refresh button turns into the call to action.
- **What the built-in token cannot read.** It reaches only the factory repository. Pull requests in other repositories show "not readable with the built-in token" until the client uses a client App (ADR-040). Section 6.3 lists what else needs it.
- **No live status.** Between snapshots the page can be up to one schedule old. After a command, the reconcile run refreshes it (`workflow_run`), usually within minutes.

---

## 4. Screen map

The dashboard follows the structure of the clickable prototype (`lumen-factory-ui/`). Every prototype feature and how it is delivered is listed in [UI-FEATURE-MAP.md](UI-FEATURE-MAP.md).

```mermaid
flowchart TB
    SETUP["Setup page"] --> HOME["Home<br/>portfolio · waiting for you · results"]
    HOME --> ME["Assigned to me"]
    HOME --> APPS["Applications"]
    HOME --> ACT["Activity<br/>(audit)"]
    HOME --> SET["Settings<br/>(company-wide)"]
    APPS --> ADD["Add application<br/>(design only: today a factory.yml PR)"]
    APPS --> APP["One application"]
    APP --> LINE["Line"]
    APP --> WORK["Work"]
    APP --> APPR["Approvals"]
    APP --> PRS["Pull requests"]
    APP --> RUNS["Runs"]
    APP --> QA["QA"]
    APP --> SEC["Security"]
    APP --> DEP["Deployments"]
    APP --> CON["Connections"]
    APP --> CTL["Controls"]
    WORK --> ITEM["Work item page<br/>overview · spec · code review · verify · runs · timeline"]
    LINE --> ITEM
    APPR --> ITEM
```

Global header on every page: factory switcher, search (work item key, PR number), **Refresh** (opens the Run workflow page), **Stop the line** (opens the variables page), and "Data as of" with a stale warning.

---

## 5. Screens in detail

Each screen lists what it shows and what you can do. Data comes from the snapshot (section 3). Every button is a handoff link as described in section 6; where a table below still describes an API call, read it as that handoff. "Dispatch X" now means the Run workflow page of X, or a `/factory` command.

### 5.1 Setup page

Shows the latest `factory-setup` run (result, when, a link to its job summary where the checklist lives) and a link to run it again in `check` mode. If there is no run yet it links to the workflow. There is no wizard and no setup token (the setup wizard, App creation in the browser and the sign-in helper were removed by ADR-041; their code is in `archive/`). A client App, if the client wants one, is created on GitHub as in [CLIENT-SETUP.md](CLIENT-SETUP.md).

### 5.2 Home

**Shows:** header line (applications on the line · agents working · gates waiting for people); **Waiting for you** (spec approvals, control changes, spot checks, releases — each with age and a **Review/Check** button); **Lines** table with one row per app and a count per station and gate (In · Spec · Gate · Build · Verify · Gate · Stage · Gate · Prod), the app's autonomy **mode**, shipped in 7 days, and markers for "waiting at a gate" and "failed or incident"; **Results since <date>** (security findings fixed and open highs before→now, time to fix a high, Jira issues closed, engineer hours saved, revert rate vs the team's own, spend and cost per change); the three guarantees every change carries.

| Action | Who | How |
|---|---|---|
| Review / check an item | Named signer | Opens the work item or spot check at the right tab |
| Open an app's line | Anyone | Navigates to App · Line |
| Change the results period | Anyone | Recomputed in the browser from metrics snapshots |
| **Export** results | Anyone | CSV / PDF generated in the browser |

### 5.3 Assigned to me

**Shows:** every gate where I am the named signer, grouped by application ("nothing waiting on kyc-gateway"); a side panel for the selected item: signed so far, waiting for, what it touches (critical paths highlighted), estimate (tasks, lines, cost range), the proposal summary, the other-model review, questions the agent asked and their answers.

| Action | Who | How |
|---|---|---|
| **Approve spec** | Spec signer | PR review `APPROVE`, then merge if all required approvals are in |
| **Request changes** | Spec signer | `REQUEST_CHANGES` review + dispatch `factory-spec` with the comments |
| **Reject** | Spec signer | Close the spec PR; item → `stage:rejected` with reason |
| **Comment** | Anyone | PR comment |
| Approve a **control change** | Named control approvers | Approve + merge the config PR on `factory.yml` |
| Complete a **spot check** | Assigned reviewer | **Passed** closes the spot-check item; **Problem found** demotes that kind of work and opens a fix item (dispatch `factory-intake`) |
| Approve a **release** / **production action** | Environment reviewer | `POST .../actions/runs/{id}/pending_deployments` |

A note explains that the same requests arrive as GitHub review requests and Slack messages; approving in GitHub is recorded the same way.

### 5.4 Applications

**Shows:** all applications with team, language, criticality, connected tools (icons), gates waiting, status (e.g. "3 high vulnerabilities", "low test coverage", "canary 25%", "incident open", "setup blocked: secrets found") and shipped in 7 days. Filters: All, Critical, Setting up.

| Action | Who | How |
|---|---|---|
| Open an application | Anyone with access | App · Line |
| **Add application** | Factory admin / app owner | Opens §5.5 |

### 5.5 Add application (wizard)

> **Design only (ADR-041):** this wizard is not built in the snapshot dashboard. Today a new application is a pull request that adds an `apps[]` entry to `factory.yml` (the draft from `factory-setup` is the starting point), and the readiness report comes from the **factory-onboard** workflow via its Run workflow page. Repo lists below that say "from the App's installation" apply to `client-app` mode only. The steps stay as the longer-term design.

Five steps; the draft is a branch and PR `onboard/<app>` on the factory repo, so it can be saved and resumed.

| Step | What the person does | How |
|---|---|---|
| 1. Application | Name, team, owner, criticality (critical / high / medium / low) | Draft `apps[]` entry committed to the onboarding branch |
| 2. Connect tools | Pick repos (from the App's installation), Jira project, Argo CD staging/production apps, scanners (Trivy, SonarQube, Snyk, CodeQL), Sentry, Grafana dashboard (needed for canary checks), PagerDuty service, AWS account — each shows **Found** when discovered | Repos via `GET /installation/repositories` (through a dispatched workflow); other tools discovered by dispatch `factory-onboard` `step: discover` on the ops runner; credentials saved as encrypted secrets; a note shows where code is processed and that nothing is kept or trained on |
| 3. Gates | Choose **Strict** or **Standard**, then signers for spec approval, code review (any 1 / any 2 of a team) and release | Fills `gates` and `autonomy` in the draft |
| 4. First scan | Watch progress: tests and coverage, flaky tests, vulnerabilities, **live secrets**, Argo CD deploy + rollback check, starter hidden tests | Dispatch `factory-onboard` `step: scan` → *snapshot* `onboarding/<app>.json`. Live secrets **block the start**; **Ask AppSec to rotate** creates an item for the security team |
| 5. How to start | **Watch for 30 days** (recommended), **Propose**, or **Open PRs**; option to start with scanner findings and dependency updates only, then Jira bugs | Sets `autonomy.mode` and enabled lanes; **Continue** merges the onboarding PR once nothing blocks it |

### 5.6 App · Line

**Shows:** the line as columns — Intake · Spec · *Spec approval* · Build · Verify · *Code review* · Staging · *Release* · Production — with "agents work" and "a person signs off" columns styled differently; each card shows key, title, age and its live detail (events per hour, question asked, step x of y, hidden tests x of y, back to build, scanning, 1 of 2 approvals, waiting time). Staging shows the Argo CD version and health; Production shows the canary step and error rate (*snapshot*). Below: all pull requests with their path through the line (passed on its own / signed by whom / waiting at a gate) and cost; time waiting at each gate over 7 days; changes shipped and how many passed review on their own.

| Action | Who | How |
|---|---|---|
| Open a card | Anyone | Work item page |
| Sign a gate from a card | Named signer | Same as §5.3 |
| **Refresh** | Anyone | Dispatch `factory-reconcile` |

### 5.7 App · Work

**Shows:** every work item for the app: key, title, source (Jira, Sentry, scanners, Renovate/Dependabot), station, status, cost. Tabs: Open, Waiting for people, Shipped. Source filter. Jira sync status ("PAY synced 40s ago"). Items flagged "hidden instruction removed" or "linked to INC-…".

| Action | Who | How |
|---|---|---|
| **New request** | Requester | See below |
| **Sync** Jira now | Requester | Dispatch `factory-intake` `sync: jira` |
| Open an item | Anyone | Work item page (§5.16) |

#### New request

A form generated from the factory repo's issue templates (feature, bug, chore), plus:

- **App** picker (from `factory.yml`), **priority**, attachments (logs, screenshots — uploaded as issue attachments via a link to GitHub, since the API cannot upload images; or pasted as text),
- **Import from Jira**: paste a Jira key → shows it, then dispatches `factory-intake` with the key (the workflow reads Jira with its own token),
- **Import pen-test report**: upload a CSV/JSON/PDF → committed to `intake/reports/` on a branch and dispatched to the intake bundle, which splits it into findings.

**How:** `POST /repos/{o}/{factory}/issues` with the template body and labels. The `issues: opened` event starts intake automatically. The new card appears in *Intake* and updates live.


### 5.8 App · Approvals

**Shows:** open gate requests (gate, change, signer, waiting); decisions made today (approved, sent back, released, spot check passed — with who and when); where signers receive requests (Slack channel + GitHub review requests); **Who signs on this app** per gate with average wait; the escalation rule ("after 4 working hours the request goes to the backup signer; nothing is ever approved by timing out").

| Action | Who | How |
|---|---|---|
| **Review** a request | Named signer | Opens the matching tab of the work item |
| Change signers / backup / escalation time | Control approvers | Opens App · Controls (changes are config PRs) |

### 5.9 App · Pull requests

**Shows:** a banner for any blocked PR ("asked to fix a flaky test, the agent deleted the assertion instead"); tabs Open / Merged / Spot checks; a table of PRs with kind, progress through spec · build · verify · review · staging · release, current state, cost and size. Selecting a PR opens a side panel with:

- **Why it stopped here** — the rules that applied (e.g. "features always get code review; touches `internal/auth`, so it needs two people"), or **Will pass on its own** with the rule and its clean record;
- **Signed so far / still needed**;
- **Reviewer model** comments (a different vendor);
- **Receipt** — signed build hash, what was asked for and who approved the spec, which model wrote it and where, who reviewed it, tests (including hidden), scans, what the agent could reach, cost vs cap (ARCHITECTURE §19.5);
- the diff.

| Action | Who | How |
|---|---|---|
| **Approve** | Code owner | PR review `APPROVE`; merge when requirements are met (or the factory merges if this kind may pass on its own) |
| **Request changes** | Code owner | `REQUEST_CHANGES` review |
| **Instruction for the agent** + **Send back** | Code owner | Review comment, then dispatch `factory-build` `mode: revise` |
| **Hold for review** | Anyone with write | Label `hold-for-review`; auto-pass will not merge it |
| **Quarantine test** | Code owner | Dispatch `factory-fix` `mode: quarantine-test` |
| **Open in GitHub** | Anyone | Link |

### 5.10 App · Runs

A list of active and recent runs, and a **live run page** for each:

**Shows:** station, running time, cost vs cap; agent harness and branch; **step x of y**; the step-by-step **log** (read, find, edit, test, check, commit — published by the bundle runner as a GitHub check run that updates every step); **Changes** so far (compare view); the goal and done-when; steps so far including model switches ("fix failed, switched to a stronger model"); **Access for this run** (branch it can push, token expiry countdown, network, secrets: none).

| Action | Who | How |
|---|---|---|
| **Pause** | Lead / engineer | Label `paused`; the runner stops after the current step and keeps the branch |
| **Resume** | Lead / engineer | Remove label + dispatch the stage again |
| **Take over** | Engineer | Label `needs-human`; shows the checkout command; the factory stops pushing |
| **Stop run** | Lead / engineer | `POST .../actions/runs/{id}/cancel` |

### 5.11 App · QA

**Shows:** tests in the repo (and growth this month), hidden tests (and "agents never see these"), bugs caught by hidden tests in 30 days, coverage, flaky tests and how many are quarantined; a banner when a hidden test sent work back to build (with the failing expectation — visible to people only); **hidden test suites** with test count, owner, pass rate and bugs caught; coverage of critical code paths; flaky tests with failure rate and status. All *snapshot* data from `qa/<app>.json`.

| Action | Who | How |
|---|---|---|
| **Add test** / edit a suite | QA team (suite owners) | PR on the holdout repo (ARCHITECTURE §19.3); only people with access to that repo can do this |
| Review starter tests drafted by the factory | QA team | Holdout repo PR review |
| **Open run** for a hidden-test failure | Anyone | Runs page |
| Quarantine / un-quarantine a flaky test | QA / engineer | Dispatch `factory-fix` `mode: quarantine-test` (or revert) |

### 5.12 App · Security

**Shows:** "Scanners find it, the factory fixes it, your team approves"; KPIs — open findings by severity, confirmed exploitable, fix PRs waiting for review (each with a reproducing test), fixed and shipped in 30 days, time to fix a high (vs before). Tabs: Open / Fixed / Accepted risk. Findings table: severity, title and location, found by, **confirmed** (exploit reproduced / not reachable / false positive), fix PR status — unreachable code ranked last. Scanners for this app with last run and token warnings. Rules (what blocks a merge, what agents fix, what is always reviewed). Agent safety ("1 hidden instruction removed this week; no agent asked for more access than it had"). Pen tests: authorisation status, past runs and reports.

| Action | Who | How |
|---|---|---|
| **Fix confirmed findings** | Security | Dispatch `factory-fix` for all confirmed findings without a fix PR |
| **Scan now** | Security | Dispatch `factory-verify` `scope: app` |
| **Download SBOM** | Anyone | Latest SBOM artifact, or GitHub's dependency-graph SBOM export |
| Send one finding to fix | Security | Dispatch `factory-fix` |
| Mark **false positive** / **accept risk** (with expiry) | Security lead | Labels + reason comment; scans suppress that fingerprint until expiry |
| Start / stop a **pen test**; renew authorisation | Security | Dispatch `factory-verify` `pentest: targeted|full`; cancel run; authorisation PR |
| Edit security rules | Control approvers | Config PR |

### 5.13 App · Deployments

**Shows:** a banner when a release is waiting ("Release 2026.11.20-1 is waiting for Sam · 3 changes, all checks passed on staging"); Argo CD applications (preview apps, staging, each production region) with cluster, version, sync, health and deploy time; **canary** progress (traffic %, next step and when) with analysis metrics against their limits (5xx rate, p99 latency, business metric), measured by Grafana; **incidents** with the agent's analysis, suggested runbook action and evidence; **production actions** (roll back, restart, scale, turn off a flag, delete data) with who may do each (agent / SRE on call / never) and the last drill result. All *snapshot* data from `deployments/<app>.json` and `incidents/<app>.json` (ARCHITECTURE §19.4). Release history and rollback.

| Action | Who | How |
|---|---|---|
| **Review release** → **Approve deployment** / **Reject** | Release reviewer | Pending deployment on environment `production` |
| **Create release** (pick ready items) | Release manager | Dispatch `factory-release` |
| **Pause** / **Roll back** canary | SRE on call / release manager | Dispatch `factory-ops` `action: pause|rollback` → environment `production-ops` approval (pre-approved if that action passed its drill and config allows the agent) |
| Run a suggested incident action (e.g. **Switch to backup acquirer**) | SRE on call | Dispatch `factory-ops` with the runbook action → `production-ops` approval |
| **Evidence** for an incident | Anyone | Opens the investigation artifact |
| Run a drill now | SRE | Dispatch `factory-drills` `action: …` (staging only) |

### 5.14 App · Connections

**Shows:** every tool connected to this app, grouped (code and work · deploy · security scanning · running in production): GitHub repo, Jira project, Argo CD apps, Kubernetes namespace, Trivy, Snyk, SonarQube, Sentry, Grafana, PagerDuty, AWS account, LaunchDarkly — each with what it is used for, **what the factory may do** with it, and status (connected, synced N ago, healthy, rolling out, token expires in N days) from the scheduled self-test (*snapshot* `connections.json`).

| Action | Who | How |
|---|---|---|
| **Connect a tool** (Datadog, Prometheus, Terraform, Slack channel, …) | App owner / admin | Form → config PR + encrypted secret |
| **Edit** a connection | App owner / admin | Config PR (scope changes need control approvers) |
| **Renew** an expiring token | App owner / admin | Encrypted secret update; then dispatch `factory-selftest` |
| Test a connection | App owner | Dispatch `factory-selftest` `connection: …` |

### 5.15 App · Controls

**Shows:** "What the factory may do on <app>" and who must approve changes to it; the **autonomy steps** (Watch · Propose · Open PRs · Pass review on its own) with the current one and its history; **access** — can / cannot lists (read repo and Jira; push its own branches; run tests in a sandbox with no internet except package mirrors; read staging logs — and cannot: see secrets, merge to main or change branch rules or CI, touch production, edit hidden tests, read customer data, turn off a scanner); **gates on this line** with signer, exceptions and average wait; the **pass-on-its-own** rule (after N clean changes; a revert or deleted test resets the count); a **kind-of-work** table for normal and critical code with the current record (e.g. "212 clean", "18 of 50"); **critical code** paths; **spot-check** rates, items waiting and 90-day pass rate. Data: `factory.yml` + *snapshot* `track-record/<app>.json` (ARCHITECTURE §19.1).

| Action | Who | How |
|---|---|---|
| Change autonomy mode | Control approvers | Config PR (moving up needs the named approvers; dropping down can be merged by one of them immediately) |
| **Add gate** / **Edit** a gate (signers, exceptions, second reviewer, backup, escalation) | Control approvers | Config PR; the setup workflow then updates rulesets, CODEOWNERS and environments |
| Let a kind of work pass on its own | Control approvers | Approve the control-change PR the factory opened when the record reached the threshold |
| Edit **critical code** paths | Control approvers | Config PR (also regenerates CODEOWNERS lines) |
| Change spot-check rates | Control approvers | Config PR |

### 5.16 Work item page

Reached from any card or row. Tabs:

#### Overview tab

**Shows:** request (original text and the cleaned-up problem statement side by side), type, app, tier, current stage with a progress bar across the lifecycle, linked spec PR, app PRs, findings, cost so far, and any open question from the factory.

**Actions:**

| Action | Who | How |
|---|---|---|
| Answer a factory question | Requester / lead | Comment on the issue; then **Continue** = dispatch the waiting stage |
| Change tier | Lead | Edit `tier:*` label (`PUT .../issues/{n}/labels`) + dispatch `factory-spec` if a spec is now needed |
| Change app / repos | Lead | Edit metadata via dispatch `factory-intake` with overrides (the workflow is the single writer of metadata) |
| Assign / watch | Anyone with triage | `POST .../issues/{n}/assignees`; watch is stored locally |
| Pause / resume | Lead | Add/remove `stage:paused`; workflows exit early when present |
| Cancel | Lead | Cancel active runs (`POST .../actions/runs/{id}/cancel`), close issue as not planned |
| Retry stage | Lead | Dispatch the stage workflow with `retry: true` |

#### Spec tab (Gate 1: spec approval)

**Shows:** rendered `spec.md` (Markdown + Mermaid diagrams), `slices.json` as a visual checklist with repo and dependency arrows, affected repos, open questions highlighted, version history (each regeneration is a commit; side-by-side diff between versions), review status and required approvers.

As in the prototype's spec page, it also shows: the gate status line ("Dev approved 12m ago. Waiting for you as product owner"); **Problem**, **Approach**, **Files** (new / changed, critical code flagged), **Done when**; how many hidden tests QA added for this change; **Tasks after approval**; **Reviewed by other models** (explained the design back correctly, edge cases, security, notes); **Questions the agent asked** with the answers (and any split into a new item); **After this gate**: estimate (lines, cost range), who reviews the code (two people for critical code), who signs the release. A link to the source Jira issue.

**Actions:**

| Action | Who | How |
|---|---|---|
| Generate / regenerate spec | Lead | Dispatch `factory-spec` (`issue_number`, optional `guidance` text) |
| Comment on a line | Anyone with access | `POST /repos/{o}/{factory}/pulls/{n}/comments` on that line of `spec.md` |
| Edit the spec directly | Lead | In-page editor → commit to the spec branch (`PUT /repos/{o}/{r}/contents/{path}` with the branch) |
| Request changes + regenerate | Lead | Submit review `REQUEST_CHANGES` (`POST .../pulls/{n}/reviews`), then dispatch `factory-spec` with "use review comments" |
| Edit slices | Lead | Drag to reorder / split / merge slices → commit `slices.json` |
| **Approve & merge** | CODEOWNER for that app | Submit review `APPROVE`, then merge (`PUT .../pulls/{n}/merge`). Branch protection enforces the approver. The merge event starts `build` |
| Reject | Lead | Close PR + label item `stage:rejected` with a reason |

#### Code review tab (Gate 2)

One panel per app repo PR (microservices show several side by side).

**Shows:** PR title and description, slice coverage (which acceptance criteria each PR satisfies), CI check status, **slop-guard** report with inline annotations, file-by-file diff, sibling PRs, reviewers and required approvals, cost and turns used.

**Actions:**

| Action | Who | How |
|---|---|---|
| Comment on a diff line | Engineer | `POST /repos/{o}/{app}/pulls/{n}/comments` |
| Request a revision | Engineer | Submit `REQUEST_CHANGES` review, then dispatch `factory-build` with `mode: revise` (the dev bundle reads the comments) |
| Approve | Code owner | `POST /repos/{o}/{app}/pulls/{n}/reviews` with `APPROVE` |
| **Merge** | Engineer with merge rights | `PUT /repos/{o}/{app}/pulls/{n}/merge` (method from repo settings). Branch protection and required checks still apply. "Merge all" merges sibling PRs in dependency order and stops at the first one GitHub refuses |
| Re-run failed checks | Engineer | `POST /repos/{o}/{app}/actions/runs/{id}/rerun-failed-jobs` |
| Take over | Engineer | Shows the branch name and a "check out locally" command; marks item `needs-human` so the factory stops pushing |
| Convert draft → ready | Engineer | GraphQL `markPullRequestReadyForReview` |

#### Verify & findings tab

**Shows:** which version is on staging per repo (from `version_url`, fetched by the reconciler and stored in metadata — the browser does not call staging directly), scan results for this change, pen-test results for this change, findings linked to this item with severity and status, "ready to release" checklist.

**Actions:**

| Action | Who | How |
|---|---|---|
| Re-run verify | Security / lead | Dispatch `factory-verify` (`issue_number`) |
| Run targeted pen test | Security | Dispatch `factory-verify` with `pentest: targeted`; refused by the workflow without a valid authorization |
| Mark finding false positive | Security | Comment with reason + label `finding:false-positive`; future scans suppress that fingerprint |
| Accept risk | Security lead | Label `finding:risk-accepted` with expiry date in comment; shown in audit |
| Send to fix | Security | Dispatch `factory-fix` for that finding |
| Override "blocking" | Security lead | Label `verify:override` with reason; release checklist shows the override |

#### Runs & logs tab

**Shows:** every workflow run for this item (stage, status, duration, cost, model used), the bundle's `result.json` summary, artifacts list (spec drafts, test reports, PoC evidence, pen-test logs).

**Actions:** cancel run, re-run, re-run failed jobs, download artifact (`GET .../actions/artifacts/{id}/zip` — opens GitHub's signed download link), open the full log on GitHub.

#### Timeline / audit tab

A single chronological list built from issue events, PR reviews, merges, deployments and runs: *who* did *what*, *when*, with links. Export as CSV or Markdown for auditors.

### 5.17 Activity

**Shows:** every gate decision, agent action and rule change, newest first: time, who (person, agent, rules engine), what, application, and **because** (the rule or gate that allowed it). Filters: All, Gate decisions, Agents, Rule changes. "Records can't be edited" — the log is append-only and hash-chained on a protected branch (ARCHITECTURE §19.5).

| Action | Who | How |
|---|---|---|
| Filter / search | Anyone | In the browser |
| **Export for audit**: applications, period, sections (gate decisions and spot checks, test and scan results, build signatures, full agent transcripts) | Factory admin / auditor role | Dispatch `factory-evidence` → zip artifact (optionally to the client's S3) |

### 5.18 Settings (company-wide)

Repos, Jira projects, Argo CD apps and scanners are set per application (Connections). Settings holds what applies to every app:

- **Where your code goes**: where runs happen (the client's own AWS account and region), code kept after a run (none — sandboxes destroyed), used for training (never; zero-retention model accounts), secrets agents can see (0); **See the data flow** opens a step-by-step diagram of where data travels.
- **Accounts the applications pick from**: the client's own identity (their App or service account, if any) and Jira site, with how many apps use each.
- **Models**: each vendor and its role (writer, reviewer from a different vendor, cheap first try), caps per task and per feature, spend this month vs budget.
- **Notifications**: Slack channels per app. There is no sign-in; GitHub's own SSO applies on the pages the buttons open.
- **Company rules** (always on, every app): e.g. features always stop at code review; code review uses a different model vendor; every production release has a release gate; agents never receive secrets; agents can never delete data, change permissions or turn off security controls. App-level settings cannot weaken these.
- **Turn it off**: **Stop the line** pauses every agent within seconds (ARCHITECTURE §19.8); uninstalling leaves normal PRs and history in GitHub.

| Section | What you can do | How |
|---|---|---|
| Company rules | View; propose a change | Config PR requiring the company-rules owners |
| **Stop the line** / restart | Pause all agents | Set `FACTORY_STOP` variable + cancel running runs |
| Apps & repos | Add/remove apps; add a repo to an app; edit build/test/lint commands; staging URL; release method | Form → validated against `factory.schema.json` in the browser → commit to branch `config/<change>` → open PR → merge from the same screen if you can |
| Add repo to App installation | Opens GitHub's installation page for the App | Link (GitHub requires the org owner there) |
| Bundles | Browse catalogue with versions and changelogs; pin/upgrade versions; enable premium bundles; view a client override | Config PR |
| Policies & budgets | Risk tier rules, limits, never-edit paths, monthly budget, caps per task / per feature | Config PR |
| Models | Vendors and roles (writer, reviewer of a different vendor, cheap first try), regions, test connection | Config PR; **Test** dispatches `factory-selftest` |
| Runners | See self-hosted runners and their status; get registration token | `GET /repos/{o}/{r}/actions/runners` (admin); registration token endpoint |
| Intake | Jira mapping; issue templates editor | Config PR / template files PR |
| Secrets | See which secrets exist (never values), add/rotate | `GET .../actions/secrets`; `PUT` with libsodium-encrypted value |
| Engine updates | Current version, available versions, changelog; **Update** | Approve/merge the mirror's update PR (`PUT /repos/{o}/factory-engine/pulls/{n}/merge`) |
| People & roles | Spec approvers per app, release reviewers, security team | CODEOWNERS PR; environment reviewers API |
| Notifications | Slack/Teams events | Config PR |

### 5.19 All runs & metrics (admin views)

- **All runs**: every factory workflow run across apps with filters, queue length, active runners, spend today; bulk cancel.
- **Metrics**: merge rate, rework rate, spec acceptance, time to spec / merge / fix, revert rate, slop-guard hits per 1,000 lines, cost per merged item, per app and over time; **Generate report now** = dispatch `factory-report`.

---

## 6. Actions: handoff links

Every action is built by one small module, `factory-dev/dashboard/src/handoff.js` (tested in `tests/handoff.test.js`). Four kinds:

| Kind | What the page does |
|---|---|
| **Link** | Opens a GitHub page in a new tab (`target="_blank"`, `rel="noopener noreferrer"`) |
| **Command** | Copies `/factory <verb> <n>` to the clipboard, shows "Copied: /factory spec 12, paste it as a comment", and opens the issue or pull request at the comment box. GitHub cannot prefill a comment, so the person pastes it |
| **Form** | `issues/new?template=<feature or bug>.yml&title=...&<field ids>`: the issue form opens prefilled. Long answers are shortened to keep the address under 7000 characters, and the page says so |
| **Run workflow** | `actions/workflows/<file>`: GitHub's Run workflow page. Inputs cannot be prefilled, so the page lists what to type |

### 6.1 Old to new mapping

| Area | Old action (API with the person's token) | New handoff |
|---|---|---|
| Intake | New request: `POST /issues` | Form: prefilled `issues/new?template=feature.yml` or `bug.yml` |
| Spec | Generate / regenerate: comment `/factory spec` | Command `/factory spec <n>` + issue link |
| Issue | Comment, Close issue | Link to the issue |
| Spec PR | Approve (`POST .../reviews`) | Link to `pull/<n>/files` ("Review changes") |
| Spec PR, code PR | Merge (`PUT .../merge`), Comment | Link to the pull request |
| Spec | Edit spec (`PUT .../contents`) | Link to GitHub's edit page on the spec branch (`edit/<branch>/<path>`) |
| Code PR | Revise (`/factory revise <text>`) | Command `/factory revise` + PR link; the feedback goes in the PR's review comments |
| Item | Retry | Command `/factory retry <n>` |
| Item | Investigate, QA | Commands `/factory investigate <n>`, `/factory qa <n>` |
| Item | Build | Command `/factory build <n>` |
| State | Refresh (dispatch `factory-reconcile`) | Run workflow page of `factory-pages.yml` |
| Global | Stop / Resume the line (`PATCH .../variables/FACTORY_STOP`) | Link to `settings/variables/actions` with instructions, or `/factory stop` / `/factory resume-line` (needs a client App, section 6.3) |
| Release | Dispatch `factory-release` | Run workflow page of `factory-release.yml`; the app and issues to type are listed |
| Release | Approve / reject a pending deployment | Link to the run page |
| Ops | Run a runbook (dispatch `factory-ops`) | Run workflow page of `factory-ops.yml`; inputs listed |
| Pen test | Start (dispatch `factory-pentest`) | Run workflow page of `factory-pentest.yml`; mode and engine listed |
| Pen test | Stop | Link to the run page, where you cancel it |
| Settings | Edit `factory.yml` via PR | Link to GitHub's edit page for `factory.yml` |
| Activity | Export for audit | Download the snapshot's activity as JSON lines in the browser (no network) |
| Sign-in | Sign in, sign out, paste a token | Removed |
| Setup | Setup wizard: create App, deploy sign-in helper (temporary setup token) | Removed (ADR-041); run `factory-setup` as in CLIENT-SETUP.md |

Not carried over: the spec editor and the Request body and status-comment text inside the page (they needed API reads of raw text). The page links to GitHub instead.

### 6.2 The `/factory` command workflow

`engine-command.yml` (called by `factory-command.yml`, template caller of the same name) is the only workflow that listens for `issue_comment` (created). It replaced the comment triggers in the spec, build, fix, investigate and QA callers, which now run on `workflow_dispatch` only (plus label triggers where they had them).

Grammar (`factory-dev/engine/actions/command/grammar.js`, tested in `tests/command.test.js`): the **first line** of the comment must start with ASCII `/factory`, then a verb, then at most one argument, at most 200 characters, ASCII only. Anything else is ignored (not a command) or answered with the usage line (looks like a command, is invalid). Other lines, lookalike Unicode characters and `/factory` in the middle of a line never count.

| Verb | Argument | What it does |
|---|---|---|
| `spec` | issue number | Dispatches `factory-spec.yml` |
| `build` | issue number | Dispatches `factory-build.yml` (mode build) |
| `revise` | none, on a pull request | Finds the issue from the `factory/<n>-slug` branch; dispatches `factory-fix.yml` with mode revise, using the PR's review comments |
| `retry` | issue number | Re-dispatches the stage the item is stuck at |
| `investigate` | issue number | Dispatches `factory-investigate.yml` |
| `qa` | issue number | Dispatches `factory-qa.yml` |
| `stop` | none | Sets the repository variable `FACTORY_STOP` (needs `variables: write`) |
| `resume-line` | none | Clears `FACTORY_STOP`; accepted while the line is stopped |

Rules enforced by the workflow and by `tests/test_command_workflow.py`:
- The commenter needs write, maintain or admin permission (the existing `check-permission` action). Others get no run.
- The comment body goes only through environment variables, never into a shell script or a model. A test fails if any workflow puts an untrusted `github.event.comment.*` expression in a `run:` block.
- The reply comes from the factory identity (the built-in token, or the client App).
- While the line is stopped, only `resume-line` is accepted.
- Verbs that need more than the built-in token ask the identity action for it (`needs`).
- Not verbs: approve and merge (they happen on the pull request page, where GitHub enforces reviews) and promote (ladder, phase T6).

### 6.3 What needs a client identity

The built-in `GITHUB_TOKEN` cannot write repository variables, and cannot read other repositories. So `/factory stop` and `/factory resume-line`, and the dashboard's view of pull requests in app repositories, work fully only in `client-app` mode (ADR-040). In `github-token` mode the command replies with the manual steps (the variables page link) and the run fails visibly, and the snapshot marks those pull requests "not readable".

---

## 7. How the UI knows what is happening

- **Snapshot, not polling the API.** The page reloads `data/snapshot.json` (`cache: no-store`) every 60 seconds and on the Reload button. The file itself is as fresh as the last `factory-pages` run: every 15 minutes, after each reconcile, or when you press Refresh and run the workflow.
- **Stale warning.** More than twice the schedule old: "Data as of ... (older than expected)". A missing snapshot says to run `factory-pages`.
- **After an action.** A command starts a workflow; the reconcile that follows triggers `factory-pages` through `workflow_run`. GitHub's own pages show live status in the meantime.

---

## 8. Data the UI reads

One file: `data/snapshot.json`, built by `build_snapshot.py` from:

| Data | Source (read-only, built-in token) |
|---|---|
| Work items, stages, proof chips | Factory issues: labels and the status comment's metadata (the comment is trusted only from the factory's bot login; its text is not copied) |
| Specs | `specs/**` directory listing (links only) |
| Pull requests, checks | Open `factory/*` pull requests in the factory repo and their check runs |
| Runs | Actions API on the factory repo |
| Findings, pen test, receipts, report, activity | JSON on the `factory-data` branch |
| Settings | `factory.yml` (text shown read-only, parsed for autonomy, limits, budgets) |
| Stop line | The `FACTORY_STOP` variable passed in by the workflow |

If something cannot be read (403, 404, an empty branch) the snapshot says so in that section and the page shows "not available" instead of failing.

---

## 9. Security of the dashboard

| Risk | Control |
|---|---|
| Token theft | None to steal: no token, no sign-in, no storage except the theme choice. Content security policy `connect-src 'self'`; no inline scripts; no third-party scripts or fonts |
| XSS through issue, spec or PR text | The page builds DOM with text nodes; markdown is escaped before rendering; the snapshot carries titles and fields, not bodies |
| Data exposure | The snapshot is public to anyone who can open the site, so it holds no secrets, tokens, raw comments or agent logs (checked by the builder's tests and the schema) |
| Command injection through a comment | Fixed grammar, first line only, ASCII only; the body is passed in environment variables only; write access required; tested |
| Over-privileged workflow | `engine-pages` asks for read permissions only. `engine-command` asks for the variables token only in the step that needs it |
| Clickjacking, accidental approvals | Every approval happens on GitHub's own page |
| Supply chain of the UI | No dependencies and no build; the files are the source; deploy only from the factory's own workflow |

---

## 10. Building it (technical outline)

Plain ES modules, no dependencies, no build step (the files in `factory-dev/dashboard/` are what is deployed).

| File | Job |
|---|---|
| `src/snapshot.js` | Check the snapshot, age and stale test, find an item and its pull requests |
| `src/handoff.js` | The one place that builds links, commands and prefilled forms (tested) |
| `src/actions.js` | Renders a handoff as a link, copies the command, shows the note |
| `src/model.js`, `src/admin-model.js` | Pure logic: board grouping, report tiles, filters, routes, engine version compare |
| `src/views.js`, `src/pentest.js`, `src/deployments.js`, `src/admin.js` | The screens, reading `ctx.snap` only |
| `src/app.js` | Loads `config.json`, `labels.json`, `data/snapshot.json`; router; "Data as of" and stale warning |
| `tests/` | `node --test`, with a small fake DOM; no network |

The snapshot is built by `factory-dev/engine/actions/snapshot/build_snapshot.py` (Python, tested in `tests/test_snapshot.py`).

---

## 11. What still needs GitHub itself

A few things GitHub only allows on github.com. The dashboard links straight to the right page and then picks up the result:

- Creating and installing the client's own GitHub App, in `client-app` mode only (manifest flow ends on a GitHub confirmation page; org owner, on GitHub).
- Uploading images into issue bodies.

Everything else in this document is done inside the dashboard.

---

## 12. Build order

| Version | Scope | Plan phase |
|---|---|---|
| v0 — read-only | Board (reads the published snapshot), work item overview, spec viewer, PR status | Phase 2 |
| v1 — gates | Assigned to me, App · Line / Work / Approvals / Pull requests, work item page, new request, spec and code review actions, live run page with pause/take over/stop | Phase 3 |
| v2 — security & QA | App · Security (findings, confirmed/reachable, SBOM, pen tests), App · QA (hidden tests, flaky, coverage) | Phases 4–5 |
| v3 — full lifecycle | App · Deployments (releases, canary, incidents, production actions), Home results, Activity + audit export, receipts | Phase 6 |
| v4 — self-service | factory setup page (the sign-in helper and wizard were retired by ADR-041), Applications + Add application wizard, App · Connections, App · Controls (autonomy ladder, track record, spot checks), Settings, Stop the line | Phase 7 |
