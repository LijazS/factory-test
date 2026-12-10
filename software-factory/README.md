# Software Factory

> **Round 4 (December 2026):** the direction is **trust-first**: no GitHub App of ours, the built-in token by default, a dashboard with no sign-in, evidence packs and modernization lanes first. Read [docs/TRUST-FIRST.md](docs/TRUST-FIRST.md). Where this README or the docs mention a GitHub App, it is the client's own, in the optional `client-app` mode.

**An agentic, "lights-on" software factory that runs a product's whole lifecycle — requirements, specs, code, tests, staging, vulnerability scanning, pen testing, fixes and releases — inside the client's own GitHub, with humans approving every decision that matters.**

---

## The one-paragraph pitch

Every company has more work than engineers: feature requests waiting for specs, bugs waiting for someone to reproduce them, security alerts nobody fixes, pen-test reports that sit in a drawer. The Software Factory turns each of those into a GitHub issue and runs it through an assembly line of AI agents. Agents write the spec, the code, the tests and the fixes, and open pull requests. Humans do what humans are best at: approving the spec, reviewing and merging the code, and approving the release. Everything happens in the client's own GitHub organisation, on their own runners, with their own AI models, so their code never leaves their hands.

## Why "lights-on"

A "lights-off" factory lets agents ship code nobody has read. Current models are good at passing tests but bad at keeping a codebase maintainable over months, and teams that tried lights-off have had to rewrite large parts by hand. This factory keeps humans at three gates and spends agent effort where results can be checked by a machine:

| Gate | Who | What they decide |
|---|---|---|
| 1. Spec approval | Product owner / tech lead | "Yes, this is what we want built, and this is how." |
| 2. Code review & merge | Engineers (existing code owners) | "This code is correct and maintainable." |
| 3. Release approval | Release manager | "This goes to production now." |
| 4. Production action | SRE on call | "Yes, roll back / restart / switch over now." |

Everything between the gates is automated.

**Autonomy is earned, never assumed.** Each application starts in **Watch** (the factory works on the side and reports what it would have done), then **Propose**, then **Open PRs** (every gate signed by a person). Only after a kind of low-risk work — dependency patches, CI fixes, bug fixes that come with a failing test — has a long clean record, and a named person agrees, may that kind pass code review on its own. A revert or a deleted test drops it straight back. Features and critical code are always reviewed.

The factory also keeps **hidden tests** the agents never see, scrubs secrets before an agent reads any code, gives every change a **receipt** an auditor can read, and has a single **Stop the line** switch.

## How it works (in five steps)

```mermaid
flowchart LR
    A["Request<br/>(GitHub issue or Jira)"] --> B["Spec<br/>written by agents"]
    B --> G1{{"Human approves spec"}}
    G1 --> C["Code + tests<br/>PRs in each repo"]
    C --> G2{{"Human reviews & merges"}}
    G2 --> D["Staging<br/>scan + pen test"]
    D -->|"findings become new issues"| A
    D --> G3{{"Human approves release"}}
    G3 --> E["Production"]
```

1. **Intake.** A request arrives as a GitHub issue (or from Jira automatically). Bugs, vulnerabilities and pen-test findings arrive the same way.
2. **Spec.** A spec bundle turns the request into a short, reviewable spec: problem, acceptance criteria, affected repos, design, test plan. It is opened as a pull request in the factory repo. Merging that PR is the approval.
3. **Build.** A dev bundle implements the spec in small slices and opens a pull request in every affected repo (one per microservice). A "slop guard" checks every PR for the shortcuts AI tends to take.
4. **Verify.** After merge, the app's normal CI deploys to staging. The factory then runs vulnerability scans and an AI pen test against staging. Every real finding comes with proof and becomes a new issue, which goes back to step 2 or straight to a fix.
5. **Release.** When staging is clean, a human approves the release in GitHub and the factory triggers the production deployment.

## What the client installs

Three things, all inside their GitHub organisation:

1. **A factory repo** (created from our template) — the control room for one or more applications. It holds the issues, the config file, the specs, the workflow runs and the dashboard.
2. **Nothing else by default.** The factory's workflows use GitHub's built-in token, and workflow-file changes are made by a named person in Claude Code. A client that wants cross-repo work or unattended merges can add **their own** identity (a service account or their own GitHub App); it's optional (ADR-040).
3. **A config file, `factory.yml`** — lists the apps and repos, how to build and test them, where staging is, and which AI model to use.

Monorepo or twenty microservices — it is the same factory repo; a microservice app is just one app entry with several repos.

## One dashboard for everything

Each factory has a dashboard on GitHub Pages, built to the design of the clickable prototype in `lumen-factory-ui/`. From it you can see every application's line, see everything assigned to you, review PRs with their receipts, watch live agent runs (and pause, take over or stop them), manage hidden tests, fix security findings, follow canaries and incidents, approve releases and production actions, connect tools, set each app's gates and autonomy, add new applications, export audit evidence, and stop the line. It has no server and holds no tokens (ADR-041). It shows a snapshot the factory publishes, and every button opens GitHub pre-filled, so you confirm the action on GitHub as yourself: you can only do what you are already allowed to do, and GitHub records every approval under your name.

```mermaid
flowchart LR
    U["You, in the dashboard<br/>(reads a snapshot, no sign-in)"] -->|"open on GitHub"| ACT["Your clicks<br/>(as you, on GitHub)"]
    ACT -->|"approve · merge · release · settings"| GH["GitHub<br/>factory repo + app repos"]
    ACT -->|"comment /factory ... or Run workflow"| WF["Factory workflows"]
    WF -->|"agent work, with the job's token"| GH
```

A step-by-step walkthrough of using it, from first-time setup to a feature reaching production, is in [docs/DASHBOARD.md §0](docs/DASHBOARD.md#0-how-you-use-it--a-walkthrough).

## What "bundles" are

A **bundle** is a packaged, versioned team of agents for one job: their instructions, skills, tools (MCP servers), checks and guardrails. Each stage of the factory uses its own bundle:

| Bundle | Job |
|---|---|
| `intake` | Clean up and classify incoming requests; detect duplicates |
| `spec` | Write the spec and split it into slices |
| `dev` | Write the code and tests; open PRs |
| `slop-guard` | Catch swallowed errors, loosened types, skipped tests, oversized diffs |
| `bugfix` | Reproduce the bug with a failing test first, then fix it |
| `vuln-scan` | Run SAST, dependency, secret, IaC and container scans; normalise findings |
| `pentest` | Attack staging in a sandbox; report only findings with working proof |
| `sec-fix` | Turn a finding's proof into a regression test, then patch |
| `release` | Write release notes and trigger the deployment |
| `report` | Weekly metrics: merge rate, rework, time to fix |
| `review` | A second opinion from a different model vendor on every PR |
| `merge` | No model: merges only the kinds of work a person allowed to pass on their own |
| `qa` | Drafts hidden tests for the QA team |
| `investigate` | Analyses incidents and suggests runbook actions for people to approve |
| `onboard` | Readiness scan when a new application joins |

Bundles are swappable. A client can pin versions, replace one with their own, or add new ones (for example, our pipeline-migration bundle).

## Why a client would buy it

- **Outcomes, not a toolkit.** Free agent plugins give capabilities; someone still has to wire, govern, measure and maintain them. The factory delivers verified PRs with an audit trail.
- **Their code stays with them.** Their GitHub, their runners, their models (Bedrock, Vertex or API key).
- **Native GitHub governance.** Approvals use branch protection, required reviewers and environments they already trust.
- **Measurable.** A weekly report shows what was fixed, what was merged and what needed rework.

## Where to read next

| Document | What's in it |
|---|---|
| [docs/TRUST-FIRST.md](docs/TRUST-FIRST.md) | **Current direction (round 4):** no outside identity, token-free dashboard, evidence packs for auditors, business report, CI migration first, delivered as a UST accelerator |
| [docs/ROI.md](docs/ROI.md) | The business numbers in the weekly report (hours saved, cost per change, CVE exposure window, DORA, controls coverage): how each is computed, what the client sets, a worked example |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Every component in depth: repos, identity modes, workflows, state model, bundle runtime, UI, runners, models, security |
| [docs/UI-FEATURE-MAP.md](docs/UI-FEATURE-MAP.md) | Every feature of the clickable prototype (`lumen-factory-ui/`) and how the Pages dashboard delivers it |
| [docs/DASHBOARD.md](docs/DASHBOARD.md) | The Pages dashboard: how to use it (walkthrough), the snapshot, every screen, the GitHub handoff for every action, security, build order |
| [docs/BUNDLES.md](docs/BUNDLES.md) | Bundle format and every bundle's inputs, outputs, tools and guardrails |
| [docs/FLOWS.md](docs/FLOWS.md) | Flowcharts and sequence diagrams for every flow |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Architecture decision records: what we chose, the alternatives, and what is still open |
| [docs/PLAN.md](docs/PLAN.md) | Phased build plan with exit criteria, metrics and risks |
| [docs/RELEASE.md](docs/RELEASE.md) | CI/CD per part, versioning, and SOPs for release, client upgrade, hotfix/rollback and permission changes |
| [docs/SELF-RUNNING.md](docs/SELF-RUNNING.md) | December 2026 update: sensors create work orders, proof gate, closest competing products |
| [docs/CLIENT-SETUP.md](docs/CLIENT-SETUP.md) | Step-by-step onboarding for a client |
| [pilot/](pilot/README.md) | Pilot kit: security review pack, threat model, ROI calculator, UST pitch outline, pilot plan |
| [examples/](examples/) | Example `factory.yml`, workflows, bundle manifest, issue template, GitHub App manifest (optional `client-app` mode), pen-test authorization |
| [diagrams/](diagrams/) | Every diagram from the docs as a standalone SVG, for slides and sharing |

## Glossary

| Term | Meaning |
|---|---|
| **Factory repo** | The client's central control repo for one or more apps |
| **Engine** | Our reusable workflows, actions, bundles and UI that the factory repo runs |
| **App repo** | A client repo containing application code (one or many per app) |
| **Bundle** | A versioned package of agents, skills, tools and checks for one stage |
| **Bundle runner** | The common action that loads a bundle and runs it safely |
| **Work item** | One factory issue: a feature, bug, vulnerability, finding or migration |
| **Gate** | A human approval point (spec, merge, release) |
| **Client identity** | Optional: the client's own GitHub App or service-account token (`FACTORY_IDENTITY` = `client-app` or `client-token`), for other repos and unattended merges; the default is the workflow's built-in token |
| **Snapshot** | The one JSON file (`data/snapshot.json`) the factory's workflows publish with the dashboard; the dashboard reads only that |
| **Handoff** | A dashboard button that opens GitHub pre-filled: a page, a copied `/factory` command, an issue form or the Run workflow screen |
| **Lights-on** | People sign the gates; autonomy for a kind of work is earned from its record and granted by a person |
| **Autonomy mode** | Watch · Propose · Open PRs · Pass on its own, set per application |
| **Hidden tests** | Tests kept in a separate repo the agents cannot read, run after the agent finishes |
| **Receipt** | Per-change record: who asked, which model wrote and reviewed it, tests, scans, access, cost, who signed |
