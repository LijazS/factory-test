# Lumen Factory: product plan for an enterprise autonomous software factory

*Lumen Factory extends Lumen into a full software factory, alongside Stagecraft and GitLift. Built on the November 2026 feasibility study "Build the verifier before the factory". The clickable UI prototype is in the `lumen-factory-ui/` folder: open `lumen-factory-ui/index.html`.*

---

## 1. What the product is

Lumen Factory is a platform an enterprise installs (SaaS, single-tenant, or self-hosted) and then **registers its applications into**. After an application is onboarded, most of its ongoing development happens inside Lumen Factory. Work arrives from Jira, Sentry, scanners, Renovate and CI. Agents design, build and verify the changes. Humans step in only at the gates the company's autonomy policy says they must.

The product's core promise follows from the feasibility study: **autonomy is an output of verification and credential discipline.** Lumen Factory does not sell "an AI that codes". It sells a governed factory in which:

1. every change is assigned to a **change class** (feature, bug fix, dependency bump, CI fix, security fix, ops remediation, greenfield, and so on);
2. every change class sits on an **autonomy rung** (R0 Observe → R4 Autonomous novel change, plus a "Never" list);
3. every change must pass **six verification gates** (G1 Design → G6 Runtime), and the agent that made a change never sees or controls the evidence that judges it;
4. a class moves up a rung only when its **measured track record** says it can, and moves back down automatically when something escapes;
5. every action is traced, signed and exportable as **audit evidence** (SOC 2 change management, ISO 27001, EU AI Act documentation).

### 1.1 Positioning

| | Coding agents (Claude Code, Codex, Devin, Cursor) | DevSecOps platforms (GitHub, GitLab, Harness) | **Lumen Factory** |
|---|---|---|---|
| Writes code | Yes | Partly (Copilot, Duo) | Yes, by orchestrating swappable agents |
| Decides *whether* a change may merge without a human | No | No | **Yes, per change class, from evidence** |
| Hidden holdout verification | No | No | **Yes (Holdout Vault)** |
| Credential isolation for agents | Partial | Partial | **Yes (Credential Broker, reader/writer split)** |
| Autonomy ladder with promotion and demotion | No | No | **Yes** |
| Audit evidence pack | No | Partial | **Yes** |

The coding agent is a commodity worker inside Lumen Factory. The moat is the policy engine, the verification assets (holdouts, digital twins, test-integrity guards) and the track-record data each customer accumulates.

### 1.2 Design principles

1. **Humans approve intent and risk, not keystrokes.** Human time goes to G1 (is this the right design?) and to high-risk G5 review, not to babysitting runs.
2. **No verifier the agent can read.** Holdout scenarios, the reviewer's model vendor, and the scanner configuration live outside the worker's reach.
3. **Deterministic controls over prompts.** Policy-as-code, IAM deny rules, admission control and token scoping, not "please don't delete the database".
4. **Git is the only write path to production.** Agents open PRs; GitOps applies them.
5. **Everything reversible, everything attributable.** Canary, flag, rollback, signed provenance.
6. **Fail toward a human.** Any ambiguity, integrity alarm, budget overrun or injection signal becomes a human gate, never a silent retry.
7. **One kill switch.** A single control pauses all autonomy across the org in under a second.

### 1.3 How we sell it

**Do not sell "an AI software factory" or "autonomous development".** Enterprise buyers, and especially CISOs, push back on that. Sell this instead: *clear the work your teams never get to, inside the controls you already have, with a named person approving every step.*

**Start with the easiest win: security fixes.** Customers' scanners already find thousands of issues that nobody fixes. Lumen Factory opens a fix PR for each confirmed finding, with a test that reproduces it, and the customer's team approves it. The CISO is the buyer, the risk is low and the value is easy to measure ("open highs 212 → 31, time to fix 41 days → 2.4 days"). After that, expand to dependency updates, flaky tests and small Jira bugs, and only later to features.

**The pilot is easy to say yes to:** one application, 30 days, in **Watch** mode. The factory opens nothing. It works each issue and finding on the side, then delivers a report: what it would have changed, next to what the team actually shipped. The customer moves up a step only when they choose to.

**Four steps, set per application and changed only by its owner and AppSec:**

| Step | What the factory does | Who opens the PR |
|---|---|---|
| 1 · Watch | Reads Jira and the repo, writes a report of what it would have done | Nobody |
| 2 · Propose | Posts specs and draft fixes as Jira comments | A developer |
| 3 · Open PRs | Opens PRs that stop at every gate | The factory; a person approves each one |
| 4 · Pass review on its own | Only for kinds of work the owner names, after 50 clean changes; spot-checked | The factory |

A revert or a deleted test drops that kind of work back to step 3 automatically.

**What buyers worry about, and the product's answer:**

| Concern | Answer in the product |
|---|---|
| Our code leaves our network | Runs in their own cloud account (or single-tenant, or air-gapped). Models through their own Bedrock / Azure OpenAI / Vertex accounts or self-hosted. Zero retention, no training. Settings shows "Where your code goes" and a data-flow diagram. |
| Secrets | Agents never receive secrets. Repos are secret-scanned before any agent reads them, `.env` and key files are never mounted, and credentials last one task and cover one repo. Onboarding blocks the line while a live secret exists. |
| AI touching production | Agents hold no production credentials. Production changes only go through the customer's Argo CD after a person signs the release gate. |
| Bugs and made-up code | Hidden tests the agent cannot see, a reviewer model from a different vendor, then a human review. |
| New vulnerabilities | The customer's scanners run on every PR, plus signed builds, an SBOM and a licence check. A new high blocks the merge. |
| Who is accountable | Every change names the person who approved it, or the rule a person set. The activity log cannot be edited and exports SOC 2 / ISO evidence. |
| Prompt injection from tickets | Ticket text is untrusted; hidden instructions are removed and logged. |
| Runaway cost | Caps per task, per app and per month. |
| Lock-in | Everything lives in their GitHub, Jira and Argo CD. Uninstalling leaves normal PRs and history. |
| Developer pushback | Developers own each app's controls, and approve in the tools they already use (GitHub review, Slack). |

**Every PR carries a receipt:** what was asked for and who approved the spec, which model wrote it and where it ran, who reviewed it, tests and hidden tests, scans, what the agent could reach, cost and time. The receipt is stored with the change for audit.

---

## 2. Users and roles

| Role | Primary job in Lumen Factory | Main screens |
|---|---|---|
| **Platform admin** | Install, connect identity and integrations, set org-wide policy, manage the credential broker | Integrations, Governance, Settings |
| **Application owner** (eng manager or tech lead) | Register and onboard an app, own its autonomy policy, approve rung promotions | Applications, App overview, Autonomy policy |
| **Product owner** | Answer the intake interview, approve specs and acceptance scenarios (G1) | Work items, Design reviews, Human gates |
| **Engineer / reviewer** | Review R1 PRs, handle escalations, take over a stuck run | Pull requests, Agent runs, Human gates |
| **Security lead** | Own the security lane, triage validated findings, approve auth/crypto changes, define the "Never" list | Security, Human gates, Governance |
| **QA lead** | Own the holdout scenario suite, digital twins, flaky-test policy | QA and testing |
| **SRE / platform engineer** | Own runbooks, canary thresholds, R3 ops allow-lists, incident handling | Platform and ops |
| **Auditor / compliance** | Read-only: export evidence packs, sample auto-merged changes | Governance and audit |
| **FinOps** | Budgets, model routing, spend per app and per class | Governance (Cost) |

RBAC is scoped **org → business unit → application → environment**. Every human gate names the role that can clear it, and separation of duties is enforced: the person who requested a change cannot be the only approver of its high-risk merge.

---

## 3. Core concepts (domain model)

| Entity | Description | Key fields |
|---|---|---|
| **Organization / Tenant** | The enterprise | SSO config, data residency, kill-switch state, global budgets |
| **Application** | A registered codebase plus its runtime | repos, tracker project, environments, owners, risk tier, onboarding status, factory readiness score |
| **Environment** | preview / dev / staging / prod | cluster or account, GitOps repo, deploy strategy, data classification |
| **Module / Risk zone** | Path globs inside an app with a risk label | e.g. `src/auth/**` = critical, `src/ui/**` = low |
| **Change class** | The lane a change belongs to | id, detection rules, default gates, current rung per app |
| **Work item** | A unit of demand | source (Jira, Sentry, scanner, Renovate, CI, human), class, risk, linked spec, status |
| **Spec** | Approved description of the change | problem, design, files to touch, data structures, acceptance scenarios, ADR links, version |
| **Ticket** | An executable slice of a spec (tracer-bullet) | blocking edges, budget, assigned worker profile |
| **Run** | One sandboxed execution of a ticket | worker (agent + model), iterations, sandbox id, cost, logs, trace id, outcome |
| **Gate result** | Outcome of G1-G6 for a change | gate, verdict, evidence links, verifier identity |
| **Human gate** | A pending decision for a person | type, required role, SLA, context bundle, decision, signer |
| **Autonomy policy** | Rung per (app × change class × module risk) | rung, promotion criteria, demotion triggers, history |
| **Holdout scenario** | Hidden acceptance test outside the repo | owner, coverage tag, last-run results, "escape catches" |
| **Digital twin** | Behavioral clone of a third-party service | service, fidelity score, version |
| **Credential grant** | A short-lived, task-scoped token minted by the broker | scope, TTL, run id, tool boundary |
| **Evidence pack** | Signed, exportable bundle per change | spec, diffs, gate results, approvals, SLSA provenance, traces |

---

## 4. The lifecycle inside the product

### 4.1 Onboarding an application (the setup wizard)

Onboarding is a guided, resumable wizard. Each step writes to the app's **Factory Readiness Score** (0-100), which decides which lanes can be switched on.

| Step | What happens | Automation | Human gate |
|---|---|---|---|
| 1. Basics | Name, owners, business criticality, data classification, regulatory tags (PCI, HIPAA, Annex III) | Suggest risk tier from tags | Owner confirms |
| 2. Source control | Connect GitHub / GitLab / Bitbucket / Azure DevOps repos; choose default branch, monorepo paths | Install app with least-privilege scopes; read-only clone into an analysis sandbox | Admin approves the install scopes |
| 3. Work tracking | Connect Jira (or Linear, Azure Boards, ServiceNow) project; map issue types → change classes; choose the intake label (e.g. `factory:ready`) | Field mapping suggested from history | Owner confirms mapping |
| 4. Environments and delivery | Register clouds and clusters, GitOps repo, deploy strategy (canary / blue-green), feature-flag provider | Detect Argo CD / Flux / Helm / Terraform | SRE approves; prod is read-only until Phase 3 |
| 5. Baseline scan | Test inventory and coverage, flaky-test detection, SAST/SCA/secrets/IaC scan, dependency age, architecture graph (Graphify + Serena), **credential exposure audit** | Fully automated, about 10-40 minutes | Security reviews any exposed secret (blocks activation) |
| 6. Knowledge bootstrap | Generate a short AGENTS.md, GLOSSARY.md, ADR folder, module risk map; `grill-with-docs` interview with the owner | Agent drafts, human answers | Owner approves the knowledge pack (PR to the repo) |
| 7. Autonomy policy | Pick a template (Conservative / Balanced / Maintenance-autopilot) and adjust rungs per class | Recommends rungs from readiness score | Owner and security sign the policy |
| 8. Review and activate | Summary, readiness checklist, shadow-mode option | — | Owner activates |

**Shadow mode**: for the first 1-2 weeks a newly onboarded app can run lanes at R1 even where policy says R2, so the factory builds a track record before it merges anything itself.

### 4.2 Feature lane (Jira → merged PR)

1. **Intake.** A Jira issue gets the `factory:ready` label, or is created from inside Lumen Factory. The **Reader agent** (no write tokens, no secrets) parses it and flags injection-like content. It classifies the change (class, risk zone, estimated size).
2. **Intent interview (grill-me).** If acceptance criteria are vague, Lumen Factory opens an **intent interview** for the product owner. It asks one question at a time and answers itself from the codebase wherever it can. Questions can also be pushed back to Jira as a comment or a Slack/Teams message.
3. **Design (Elephant-Goldfish).** The Elephant drafts the design doc: problem, approach, alternatives, files to touch, data structures, signatures, acceptance scenarios. Stateless Goldfish reviewers run in parallel: *Explain-back*, *Hostile edge-case*, *Security* (added by Lumen Factory, not in stock EGM), *Performance*, and *Go/No-go*.
4. **G1 human gate.** The product owner and tech lead approve the spec in the Design review screen. Approval writes the spec to git (OpenSpec delta or Spec Kit files) and syncs a summary back to Jira.
5. **Ticketing.** `to-tickets` splits the spec into tracer-bullet tickets with blocking edges. They appear as Jira sub-tasks.
6. **Build.** Each ticket runs as a **Ralph loop** in an ephemeral Firecracker or gVisor sandbox on its own worktree branch: fresh context per iteration, capped iterations, a per-ticket budget, and open-weight first attempts that escalate to a frontier model on failure.
7. **G2 build plus integrity.** Tests pass in the sandbox. The **test-integrity guard** blocks or escalates any deleted or weakened assertion, new skip, broad catch block, snapshot mass update, or coverage drop.
8. **G3 independent acceptance.** A preview environment is deployed. The **Holdout Vault** runs hidden scenarios against it, with digital twins standing in for third-party services. Results are reported to the control plane, never to the worker.
9. **G4 security.** SAST, SCA, secrets and IaC are re-scanned on the diff. A new high finding blocks the change.
10. **G5 review.** A cross-vendor LLM reviewer comments on the PR. If the policy says R1, or the diff touches a critical risk zone, a human review is required.
11. **Merge.** Merge queue, signed commit, SLSA provenance.
12. **G6 runtime.** Canary through Argo Rollouts or Flagger; automatic promote or rollback on metric thresholds.
13. **Close-out.** Jira transitions to Done, the walkthrough (screenshots, test evidence, scenario results) is attached, and the evidence pack is sealed.

### 4.3 Maintenance lanes (the default autopilot)

| Lane | Trigger | Oracle | Default rung |
|---|---|---|---|
| Dependency patch/minor | Renovate PR | Existing suite + holdouts + SCA | R2 |
| Dependency major | Renovate | Suite + holdouts + human | R1 |
| CI fix | Workflow failure on main | The failing job turning green, with no test weakening | R2 |
| Lint / format / dead code | Schedule | Suite green, zero behavior diff | R2 |
| Bug fix with reproduction | Sentry issue or Jira bug | Failing reproduction test → passing; holdouts | R2 in low-risk zones, R1 elsewhere |
| Known-class security fix | Scanner finding | Re-scan clean + proof-of-vulnerability test | R2 (R1 for auth, crypto, payments) |
| Architecture health | Weekly | Duplication and complexity budgets | R1 |
| Flaky-test quarantine | Flake detector | Re-run statistics | R2 for quarantine, R1 for deletion |

### 4.4 Security lane

- **Continuous scanning**: OpenGrep, CodeQL, Trivy, OSV-Scanner/Grype, Gitleaks/TruffleHog, Checkov/KICS, ZAP/Nuclei against preview and staging, plus SBOM generation.
- **Triage agent** dedupes findings, maps them to reachable code, and marks each one *validated* (a reproducible proof of vulnerability exists) or *unvalidated*. Only validated findings auto-generate fix tickets.
- **Fix agent** writes the fix plus a failing security test that turns green.
- **Fuzzing lane** (optional): Buttercup or OSS-CRS for memory-unsafe components.
- **Supply chain**: Sigstore signing, SLSA provenance, an allow-list for new dependencies, typosquat checks.
- **Agent security**: prompt-injection detections on intake text, credential-broker anomalies and egress violations get their own panel, because the factory is itself an attack surface.

### 4.5 QA automation lane

- **Test inventory and health**: coverage by module, flake rate, slowest tests, mutation score (sampled).
- **Test generation**: agents propose tests for uncovered risk zones, always reviewed as a separate change class ("test-only"), because tests written by the same agent as the code are not independent.
- **Holdout Vault**: scenario suites owned by the QA lead, stored outside every repo, encrypted, and runnable only by the verification service. The main KPI is **escape catches**: changes that passed G2 but failed G3.
- **Digital twins**: behavioral clones of Okta, Stripe, Slack, Salesforce and internal services, with a fidelity score from record-and-replay comparison.
- **E2E and visual**: Playwright suites, visual diffs, accessibility checks (axe), performance budgets (Lighthouse/k6).
- **Exploratory QA agent**: a browser agent that explores the preview build against the spec and files candidate bugs (R0, human triage).

### 4.6 Platform and ops lane

- **Deployments**: GitOps-only, with environment promotion visible per app (preview → staging → prod).
- **Progressive delivery**: canary analysis, thresholds and automatic rollback.
- **Incidents**: alerts from Prometheus, Grafana, PagerDuty and Sentry open an **investigation** (HolmesGPT-style, read-only) that posts its hypothesis and evidence.
- **Runbooks**: an allow-list of reversible actions (restart, scale, rollback, flag off, cache flush). Each runbook has its own rung (R0 suggest, R1 one-click human approve, R3 autonomous with verification).
- **Never list**: deleting data, backups or environments; IAM or credential changes; disabling security controls. These are enforced by OPA/Kyverno and IAM deny policies, not by the agent.
- **Chaos verification**: scheduled fault injection proves rollback and runbooks actually work before an R3 promotion.
- **Infra drift and IaC**: Terraform plans proposed as PRs only. `apply` happens through the pipeline, never from an agent.

### 4.7 Greenfield lane

A "New application" flow starts with the intent interview, then a spec and holdout scenarios written *before* code, then an R4 build in a non-production project. It ends with an onboarding hand-off, where the new app is registered like any other and its lanes start at conservative rungs.

---

## 5. Gates, the ladder, and how autonomy changes

### 5.1 Gates

| Gate | Verifier (never the worker) | Pass condition | Fails toward |
|---|---|---|---|
| G1 Design | Goldfish panel + human (feature, greenfield) | Explain-back succeeds; no blocking hostile or security finding; spec names files, structures and scenarios | Elephant redraft, then human |
| G2 Build | Sandbox CI + integrity guard | Suite and new tests green; no integrity alarm | Retry within budget, then human |
| G3 Acceptance | Holdout Vault + twins on preview | All required scenarios pass | Human (this is an escape catch) |
| G4 Security | Scanner farm | No new high or critical; PoV test green for security fixes | Security human gate |
| G5 Review | Cross-vendor LLM + policy-driven human | No blocking comment; human approval if required | Human |
| G6 Runtime | Rollouts analysis | Error and latency within thresholds during the canary | Auto-rollback, then incident |

### 5.2 Rungs

R0 Observe · R1 Propose (human merges) · R2 Auto-merge on gates (human samples afterwards) · R3 Autonomous reversible ops · R4 Autonomous novel change (non-production and greenfield only) · Never.

### 5.3 Promotion and demotion engine

- **Promotion criteria** (default, editable): N consecutive changes in this class and app (default 50) with zero reverts, zero G3 escapes, zero post-merge human-found defects, a sampled human audit pass rate of at least 98%, and no open integrity alarms. Promotion is **proposed** by the engine and **approved** by the app owner plus security (a human gate).
- **Automatic demotion**: any revert, a production incident linked to the class, an integrity alarm, a G3 escape that reached main, or an anomaly on the credential broker. Demotion happens immediately; re-promotion restarts the counter.
- **Post-hoc sampling**: at R2, a configurable percentage (default 10%) of auto-merged changes goes to a human sampling queue. The results feed the promotion criteria.
- **Risk-zone override**: a change touching a critical zone is evaluated at the stricter of its class rung and its zone rung.

---

## 6. System architecture

### 6.1 Services

| Layer (from the study) | Lumen Factory service | Implementation notes |
|---|---|---|
| L0 Intent | **Intake service**, **Interview service**, **Design service** (Elephant + Goldfish panel) | Pocock skill chain, EGM; questions routed to the UI, Jira, Slack or Teams |
| L1 Knowledge | **Knowledge service** | Git-versioned specs, ADRs and glossary; Graphify regenerated in CI; Serena MCP; Graphiti for operational memory |
| L2 Orchestration | **Orchestrator** | Temporal workflows per work item; child workflows per ticket; human-gate signals; budgets through LiteLLM |
| L3 Execution | **Sandbox fleet** | E2B / Firecracker or gVisor; ephemeral; no ambient secrets; egress allow-list; worker images per stack |
| L4 Verification | **Verification service**, **Holdout Vault**, **Twin service**, **Scanner farm**, **Integrity guard**, **Review service** | Runs in a separate trust domain from the workers; results are signed |
| L5 Delivery | **Delivery bridge** | Merge queue, GitOps PRs, Rollouts analysis hooks, Sigstore/SLSA |
| L6 Operations | **Ops service** | OTel ingestion, alert intake, read-only investigator, runbook executor |
| L7 Control plane | **Policy engine** (OPA), **Credential broker**, **Audit ledger**, **Cost service**, **Kill switch** | Append-only ledger (hash-chained); per-tenant KMS keys |
| Cross-cutting | **Integration hub**, **Event bus**, **API gateway**, **Web app** | Connectors through MCP where possible; events on Kafka or NATS |

### 6.2 Trust domains

1. **Untrusted-input domain**: Reader agents that parse Jira text, PR bodies, logs and web pages. No tokens, no write access, output limited to a structured schema.
2. **Worker domain**: sandboxes running coding agents. They receive only the sanitized spec and a task-scoped repo token for their branch. No production credentials, no access to the vault.
3. **Verification domain**: holdouts, twins, scanners and reviewers. Workers can't reach it on the network. It reports to the control plane.
4. **Control domain**: policy, broker, ledger and orchestrator. Only humans and signed service identities can change it.
5. **Delivery domain**: GitOps controllers that apply merged state. No agent identity has direct `apply` rights.

### 6.3 Credential broker

- Workers ask for capabilities ("push to branch `factory/PAY-412`", "read Sentry issue 8812"), never for secrets.
- The broker mints tokens with a TTL of 15 minutes or less, scoped to one run, and injects them at the tool boundary (MCP proxy) so they never enter a model context.
- Every grant is logged to the ledger. Anomaly rules (scope escalation attempts, unusual egress, token reuse) trigger demotion and a security human gate.

### 6.4 Data and storage

- Postgres for the domain model; ClickHouse for run, cost and metric analytics; object storage for logs, artifacts and evidence packs; an encrypted, separately keyed store for the Holdout Vault.
- Code never leaves the customer boundary in self-hosted and single-tenant deployments. In SaaS, code is processed in region and retained only as configured.
- Model providers are configurable per tenant (Anthropic, OpenAI, Google, Azure, Bedrock, Vertex, self-hosted open-weight models). The reviewer must be a **different vendor** from the coder, and the policy engine enforces this.

### 6.5 Public API and events

- REST/GraphQL for every entity, plus webhooks.
- Events: `workitem.created`, `spec.approved`, `run.started`, `gate.passed`, `gate.failed`, `humangate.opened`, `humangate.decided`, `merge.completed`, `rollout.rolledback`, `policy.promoted`, `policy.demoted`, `killswitch.engaged`.
- A CLI (`factory`) and an MCP server, so engineers can query factory state from their own agents.

---

## 7. Integrations (v1 target list)

| Category | v1 | Later |
|---|---|---|
| Identity | Okta, Entra ID, Google (SAML/OIDC, SCIM) | Ping |
| Source control | GitHub (Cloud and Enterprise Server), GitLab, Azure DevOps | Bitbucket |
| Work tracking | **Jira Cloud and Data Center**, Linear | Azure Boards, ServiceNow, Asana |
| CI | GitHub Actions, GitLab CI, Jenkins | CircleCI, Buildkite |
| Chat and notifications | Slack, Microsoft Teams, email | — |
| Observability | Sentry, Datadog, Grafana/Prometheus, OpenTelemetry | New Relic, Dynatrace |
| Incident | PagerDuty, Opsgenie | incident.io |
| Delivery | Argo CD, Argo Rollouts, Flux, Flagger | Spinnaker |
| Feature flags | OpenFeature, LaunchDarkly, Unleash | — |
| Cloud | AWS, Azure, GCP (read-only roles plus a pipeline role) | — |
| Security | OpenGrep, CodeQL, Trivy, OSV, Gitleaks, Checkov, ZAP, Nuclei; import from Snyk, Wiz, Veracode | Buttercup, OSS-CRS |
| Agents and models | Claude Agent SDK, Codex CLI, OpenHands SDK, OpenCode; LiteLLM routing | Goose, Gemini CLI |
| Knowledge | Confluence, Notion, Google Docs (read-only, through the Reader agent) | — |

---

## 8. The UI, screen by screen

The UI presents Lumen Factory as **a production line with human gates**. Each application has a **line**: stations where agents work (Intake, Spec, Build, Verify, Staging, Production) and **gates** between them where a named person signs off (Spec approval, Code review, Release, Production action). Gates, and the buttons that sign them, are the only things drawn in the accent colour. **Tool connections, approvals and controls all belong to each application.** The top-level "Assigned to me" page is a personal inbox of gates where you are the named signer, not a company-wide queue. Settings keeps only company-wide accounts, models, where code runs, and company rules.

Visual system, inspired by the engineering-instrument look of factory.ai: off-white ground with warm grey hairlines, Geist and Geist Mono, small uppercase mono labels for headings, tabs, buttons and chips, ink-black primary buttons, 3px corners, signal orange for human sign-off only, and a near-black "control room" dark mode. Real CC0 tool logos on light tiles.

| Screen | File | Answers |
|---|---|---|
| Home | `index.html` | What waits for me, every app's line and mode in one row, and results since the start |
| Assigned to me | `approvals.html` | Gates where I am the signer, grouped by application |
| Applications | `apps.html` | Each app, the tools it is connected to, gates waiting |
| Add application | `onboard.html` | Application, connect its tools, gates, first scan, how to start (Watch recommended) |
| Activity | `governance.html` | Every gate decision and agent action, and the rule behind it |
| Settings | `integrations.html` | Where code goes, company-wide accounts, models through the customer's own accounts, sign-in, company rules |
| App · Line | `app-overview.html` | The line: what sits at each station and gate right now |
| App · Approvals | `app-approvals.html` | This app's gates waiting for a person, today's decisions, who signs each gate |
| App · Work | `app-work.html` | Every work item from Jira, Sentry, scanners and CI, by station |
| Spec at a gate | `app-design.html` | A spec waiting for approval |
| Agent run | `app-runs.html` | One agent at work, with pause, take over and stop |
| App · Pull requests | `app-prs.html` | Each PR's path through the line, its cost, and its receipt |
| App · QA | `app-qa.html` | Hidden tests, coverage of critical code, flaky tests |
| App · Security | `app-security.html` | Findings from this app's scanners, which are confirmed, and the fix PRs waiting for review |
| App · Deployments | `app-platform.html` | This app's Argo CD apps, canary, incidents, production actions |
| App · Controls | `app-policy.html` | The app's step (Watch → Pass review on its own), what the factory can and cannot access, who signs each gate |
| App · Connections | `app-connections.html` | This app's tools and what the factory may do with each |

### 8.1 UX rules

- **Every automated decision is explainable in one click**: "Why did this auto-merge?" opens the gate evidence and the policy rule that allowed it.
- **Every human gate carries its whole context**, so the approver never has to open five tools.
- **Kill switch is always visible** in the top bar.
- **Colour carries meaning only**: ink = passed or running, orange = a person signs here, red = failed or blocked, grey = not applicable.
- **Write-back to the tools people already use**: Jira comments and transitions, PR comments, Slack/Teams cards with approve buttons. Lumen Factory is the source of truth, not the only window.

---

## 9. Metrics the product tracks and shows

| Metric | Why it matters |
|---|---|
| Autonomous merge rate per class | The headline value |
| Human minutes per merged change | The cost the factory removes |
| G3 escape catches | Proof that hidden verification earns its keep |
| Escape rate (post-merge defects per 100 changes) | The safety metric that drives demotion |
| Revert rate, change failure rate, MTTR | DORA continuity |
| Integrity alarms | Detected attempts to game the tests |
| Cost per merged change, per class | Unit economics |
| Human-gate SLA and queue age | Where humans are the bottleneck |
| Readiness score per app | Which apps can take more autonomy |
| Duplication and complexity budgets | Long-term erosion |

---

## 10. Packaging and pricing (hypothesis)

Sold in three steps, so the first purchase is the easiest one:

| Plan | Sold to | Includes | Price model |
|---|---|---|---|
| **Fix** | CISO / AppSec | Security findings and dependency updates: confirmed-finding fix PRs, receipts, audit export. Watch-mode pilot included | Per app per month + metered agent compute |
| **Build** | VP Engineering | Everything in Fix, plus Jira bugs and features with spec approval, hidden tests, QA automation | Per app + compute, annual |
| **Run** | Platform / SRE | Everything in Build, plus canary releases, runbook actions, incident triage | Platform fee + per app + compute |

Every plan can be deployed in our cloud (single-tenant), in the customer's cloud account, or air-gapped. The standard pilot is one application for 30 days in Watch mode, ending with a "would have / did" report.

Agent compute is passed through with a margin, hard caps per ticket and per app, and a cheap-model-first routing default. The study notes that today's token prices are probably subsidized, so pricing must survive a 2-3x increase in model cost.

---

## 11. Deployment models

1. **Multi-tenant SaaS**: fastest start; regional data planes (US, EU, India).
2. **Single-tenant cloud**: dedicated control and data planes in the customer's preferred region.
3. **Self-hosted / air-gapped**: Helm chart for Kubernetes, with open-weight models (Qwen3-Coder, GLM, DeepSeek) on customer GPUs. The sandbox fleet needs KVM-capable nodes for Firecracker, or gVisor as the fallback.

---

## 12. Compliance and governance

- **Change management (SOC 2 CC8)**: the evidence pack per change replaces "a human clicked approve" with a documented, policy-defined control set. Human sampling at R2 provides the review evidence. Validate this with an auditor early; the study found no authoritative auditor position yet.
- **EU AI Act**: Lumen Factory is not itself high-risk, but customers building Annex III software need provenance and documentation. Provide model and agent cards per run, plus traceability from spec to deploy.
- **Data protection**: per-tenant keys, retention controls, PII scrubbing in logs, region pinning.
- **Responsible-use guardrails**: offensive tools such as ARTEX are explicitly blocked. The security lane uses only the vetted defensive stack.

---

## 13. Build roadmap

Aligned with the feasibility study's phases, but sequenced as a *product* that a design partner can use early.

| Phase | Time | Product scope | Exit criterion |
|---|---|---|---|
| **0. Foundations** | Weeks 0-4 | Tenant and auth, app registration, GitHub + Jira connectors, baseline scan (tests, scanners, credential audit), knowledge bootstrap, audit ledger, kill switch | One design-partner app onboarded with a readiness score |
| **1. Supervised lanes (MVP)** | Weeks 4-12 | Orchestrator, sandbox fleet, Ralph-loop workers, G2 + G4 + G5, PR automation, Human gates inbox, Slack approvals, cost caps. Feature lane at R1 with the intent interview and EGM G1 | 3 apps; measured merge rate, revert rate and cost per merged PR |
| **2. Maintenance autopilot** | Months 3-5 | Dependency, CI-fix, lint, bug-with-repro and known-class security lanes; test-integrity guard; autonomy policy engine with promotion and demotion; R2 sampling queue | First classes promoted to R2 on evidence |
| **3. Bounded operations** | Months 5-8 | Delivery bridge with Argo Rollouts / Flagger, incident investigator, runbook allow-list (R3), OPA/Kyverno pack, chaos verification | Injected faults remediated or rolled back without a human |
| **4. Independent verification** | Months 6-12 | Holdout Vault, digital twin catalog (Okta, Stripe, Slack, Salesforce), G3 on previews, cross-vendor reviewer, architecture-health lane, QA exploratory agent, evidence-pack export | Escape catches tracked; first auditor-reviewed evidence pack |
| **5. Enterprise GA** | Year 2 | Self-hosted and air-gapped edition, BYO models, GitLab and Azure DevOps parity, greenfield lane (R4), marketplace for twins and holdout templates | 10+ paying enterprises; autonomy widened only where escape rates justify it |

### 13.1 Team for an MVP (Phases 0-2)

About 8-10 people: 1 product lead, 1 designer, 2 backend (orchestrator and policy), 1 integrations, 1 sandbox and infra, 1 verification and security, 1 frontend, 1 developer-relations or solutions engineer to embed with design partners. Use the factory on its own codebase from Phase 1 onwards.

### 13.2 Suggested tech stack for Lumen Factory itself

TypeScript (Next.js) for the web app; Go or TypeScript for services; Temporal; Postgres + ClickHouse; NATS or Kafka; OPA; E2B or Firecracker on Kubernetes; LiteLLM; Langfuse; OpenTelemetry; Sigstore.

---

## 14. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Agents game visible checks (the study's top risk) | Holdout Vault, integrity guard, cross-vendor reviewer, workers can't reach verification |
| Over-scoped credentials cause a destructive incident | Broker, Never list in IAM and admission policy, immutable backups in a separate account, onboarding credential audit that blocks activation |
| Prompt injection through Jira, PRs or logs | Reader/writer split, structured handoff schema, injection detector, no secrets in any context |
| Quality erosion over months | Duplication and complexity budgets as gates, architecture-health lane, trend dashboards |
| Auditors reject AI-only review | R2 human sampling, evidence packs, early auditor engagement, R1 fallback per class |
| Token costs rise | Cheap-first routing, per-ticket caps, open-weight support, cost per class shown to buyers |
| Customers want "full autonomy" on day one | Shadow mode, readiness score, and the promotion engine make the path visible and evidence-based |
| Platform consolidation (GitHub/GitLab add similar features) | Stay vendor-neutral across SCM, trackers and models; own verification and governance depth |

---

## 15. Open questions for you

1. **"Artex"**: if you meant Google Antigravity Artifacts, they become the design-doc, task-list and walkthrough formats in L0. If you meant the ARTEX pentest framework, it stays out, and the product blocks it.
2. **"NVIDIA ontology"**: txt2kg could power a docs-to-knowledge-graph import in the Knowledge tab. Confirm whether that's what you meant.
3. **First design partner and stack**: which app (language, SCM, cloud) should Phase 0 target?
4. **Deployment priority**: SaaS first, or self-hosted first for regulated buyers?
5. **Ticketing scope**: Jira only for v1, or Jira plus Azure Boards or ServiceNow?
6. **Greenfield**: is "create new apps from a prompt" a launch feature, or a later lane?
