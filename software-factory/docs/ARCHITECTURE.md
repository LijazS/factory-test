# Architecture

> Current direction (round 4, December 2026): identity is the built-in token by default, with the client's own identity optional (§7, ADR-040); the dashboard holds no tokens and reads a snapshot (§9, ADR-041). See [TRUST-FIRST.md](TRUST-FIRST.md).

This document describes every part of the Software Factory in depth. Design principles first, then the components one by one, then cross-cutting concerns (security, reliability, cost, observability).

> Diagrams use Mermaid and render directly on GitHub.

---

## 1. Design principles

1. **GitHub-native, no backend in v1.** GitHub Issues is the database, Actions is the compute, pull requests are the output, branch protection and environments are the approval system. We add no server until something cannot be done without one.
2. **Lights-on by default, autonomy earned.** Agents propose; humans approve at the gates (spec, code review, release, production actions). A kind of work may pass code review on its own only after a person turns that on for it, once it has a measured clean record (§19.1). Agents never deploy to production and never approve their own work.
3. **Verifiable work first.** Prefer tasks where success can be checked by a machine (a failing test that now passes, a proof-of-concept exploit that now fails, a scanner finding that clears).
4. **Client keeps control.** Code, runners, model credentials and any identity the factory uses (the job's own token, or the client's own App or service account) live in the client's organisation and cloud. Nothing is installed from outside it.
5. **One central factory repo per client.** App repos stay untouched. By default the factory lives in the app repo and uses the job's built-in token; for other repos it uses the client's own identity (§7).
6. **Bundles are the unit of capability.** Every stage is a versioned, swappable bundle run by the same bundle runner.
7. **Simple, predictable, boring.** Plain YAML config, plain Markdown specs, plain labels for status, explicit triggers. No hidden magic.

---

## 2. System context

```mermaid
flowchart TB
    subgraph People
        PO["Product owner / tech lead<br/>(approves specs)"]
        DEV["Engineers<br/>(review & merge PRs)"]
        RM["Release manager<br/>(approves releases)"]
    end

    subgraph ClientGitHub["Client GitHub organisation"]
        FR["Factory repo<br/>issues · config · specs · workflows · Pages UI"]
        AR1["App repo A"]
        AR2["App repo B"]
        AR3["App repo C"]
        APP["Client identity (optional)<br/>own App or service account"]
        ENG["Engine mirror<br/>(our versioned engine)"]
    end

    subgraph ClientCloud["Client cloud / network"]
        RUN["Self-hosted runners<br/>(verify + pentest)"]
        STG["Staging environment"]
        PRD["Production"]
        LLM["Model provider<br/>(Bedrock / Vertex / API)"]
    end

    JIRA["Jira (optional)"]
    DASH["Dashboard users<br/>(browser)"]
    DASH -->|"reads snapshot;<br/>actions open GitHub"| FR
    SCN["Scanners & pentest engines<br/>(inside runner images)"]

    JIRA -->|"automation webhook"| FR
    PO --> FR
    DEV --> AR1 & AR2 & AR3
    RM --> FR
    FR -->|"uses"| ENG
    FR -->|"cross-repo work only"| APP
    FR -->|"job token: branches, PRs"| AR1
    APP -->|"branches, PRs"| AR2 & AR3
    FR --> RUN
    RUN --> STG
    RUN --> SCN
    FR --> LLM
    AR1 & AR2 & AR3 -->|"their own CI/CD"| STG
    FR -->|"release trigger"| PRD
```

---

## 3. Repository topology

There are two kinds of repos we own the design of, plus the client's existing app repos.

```mermaid
flowchart LR
    subgraph Vendor["Our organisation"]
        ENGSRC["factory-engine<br/>(source of truth, tagged releases)"]
        TPL["factory-template<br/>(template repo)"]
    end

    subgraph Client["Client organisation"]
        ENGM["factory-engine (mirror)<br/>synced by release PRs"]
        FR["acme-factory<br/>(created from template)"]
        A1["shop-frontend"]
        A2["shop-orders"]
        A3["billing"]
    end

    ENGSRC -->|"release tag v1.x"| ENGM
    TPL -->|"Use this template"| FR
    FR -->|"uses: .../factory-engine/...@v1.x"| ENGM
    FR -->|"PRs (job token, or client identity for other repos)"| A1 & A2 & A3
```

### 3.1 Engine repo (`factory-engine`) — ours

The product. Versioned with semantic version tags (`v1.4.0`, plus moving major tag `v1`).

```
factory-engine/
├── .github/workflows/          # reusable workflows (workflow_call)
│   ├── intake.yml
│   ├── spec.yml
│   ├── build.yml
│   ├── verify.yml
│   ├── fix.yml
│   ├── release.yml
│   ├── reconcile.yml
│   └── report.yml
├── actions/                    # composite actions used by the workflows
│   ├── load-config/            # reads + validates factory.yml
│   ├── identity/               # picks the job's token by identity mode (ADR-040)
│   ├── bundle-runner/          # loads and runs a bundle (see §8)
│   ├── set-status/             # updates labels + status comment on the work item
│   ├── checkout-targets/       # checks out the app repos a work item touches
│   └── publish/                # validates result.json, then creates branches/PRs/issues
├── bundles/                    # core bundles (see BUNDLES.md)
│   ├── intake/  spec/  dev/  slop-guard/  bugfix/
│   ├── vuln-scan/  pentest/  sec-fix/  release/  report/
├── ui/                         # Pages dashboard source (static SPA)
├── schemas/                    # JSON Schemas
│   ├── factory.schema.json
│   ├── bundle.schema.json
│   └── result.schema.json
├── runner-images/              # Dockerfiles for verify/pentest runner images
├── template/                   # contents of the client factory repo template
└── docs/
```

> During development the engine, dashboard (`ui/`), App files and template live as four separate folders in `factory-dev/` (ADR-026), and are packaged into this layout at release. See RELEASE.md.

### 3.2 Engine mirror — in the client org

GitHub only lets a workflow call a **private** reusable workflow from a repo in the **same organisation or enterprise** (when that repo allows access). It cannot call a private repo in another organisation. So the client gets a private copy of the engine in their own org:

- A `sync-engine` workflow in the mirror checks for new engine releases and opens a PR that updates the mirror to the new tag. The client merges it — upgrades are reviewed like any other change.
- The mirror is read-only for everyone except that workflow and the client's platform admins.
- This also makes future GitHub Enterprise Server / air-gapped installs the same shape (the release is imported as a tarball instead of fetched).

> Alternative (open-core): make the engine public and call it directly. See DECISIONS.md, ADR-007.

### 3.3 Factory repo (`<client>-factory`) — the client's control room

Created from `factory-template`. One per client is the default; a client can run several (e.g. one per business unit).

```
acme-factory/
├── factory.yml                     # the only file that really differs per client
├── .github/
│   ├── workflows/                  # thin callers (5–15 lines each) into the engine mirror
│   │   ├── factory-intake.yml
│   │   ├── factory-spec.yml
│   │   ├── factory-build.yml
│   │   ├── factory-verify.yml
│   │   ├── factory-fix.yml
│   │   ├── factory-release.yml
│   │   ├── factory-reconcile.yml
│   │   ├── factory-report.yml
│   │   ├── factory-pages.yml
│   │   ├── factory-command.yml     # reads /factory comments (the only comment listener)
│   │   └── factory-setup.yml       # one-time setup (labels, protection, Pages, draft config)
│   ├── ISSUE_TEMPLATE/             # feature.yml, bug.yml, change.yml
│   └── CODEOWNERS                  # who approves specs (specs/**)
├── specs/                          # approved specs, one folder per work item
│   └── 0042-add-coupon-codes/
│       ├── spec.md
│       └── slices.json
├── security/
│   └── pentest-authorization.md    # signed-off scope; required before any pen test
├── bundles/                        # optional: client overrides or custom bundles
└── README.md
```

The `factory-data` branch (orphan branch, never merged) stores generated data the UI reads: `metrics/*.json`, `findings/index.json`.

### 3.4 App repos — the client's existing code

Unchanged. They keep their own CI/CD, branch protection and code owners. The factory only:

- creates branches named `factory/<issue>-<slug>`,
- opens PRs linked to the factory issue,
- reads check results and deployment status.

Optional: a 10-line "notify" workflow in an app repo can send a `repository_dispatch` to the factory on merge/deploy for faster updates. Without it, the reconciler (§6.4) picks changes up on its schedule.

---

## 4. Configuration — `factory.yml`

One file describes everything that differs between clients. It is validated against `schemas/factory.schema.json` on every run; an invalid config fails fast with a clear message.

Main sections (full example in [examples/factory.yml](../examples/factory.yml)):

| Section | Purpose |
|---|---|
| `engine` | Engine version to use (`ref: v1.4.0`) |
| `model` | Provider (`bedrock`, `vertex`, `anthropic`, `openai-compatible`), model IDs per role, auth method |
| `github_app` | App ID secret name, private key secret name |
| `apps[]` | Each application: name, repos, per-repo build/test/lint commands, staging info, pen-test scope |
| `bundles` | Which bundle and version each stage uses, plus overrides |
| `policies` | Risk tiers, max diff size, required spec types, auto-fix rules |
| `intake` | Jira project mapping, issue templates, dedupe rules |
| `runners` | Runner labels per stage (`default`, `verify`, `pentest`) |
| `budgets` | Token/cost limits per run and per month |
| `notifications` | Slack/Teams webhook secret names, who to notify |

**Monorepo vs microservices:** both are just `apps[].repos[]`. A monorepo has one repo with optional `paths` for sub-projects; a microservice app lists several repos. Several apps can share one factory.

---

## 5. Work items and state

### 5.1 Work items are GitHub issues

Every unit of work is an issue in the factory repo. Issue types (as labels):

| Type label | Created by | Starts at |
|---|---|---|
| `type:feature` | Human or Jira | Spec |
| `type:bug` | Human, Jira, or monitoring | Bugfix (repro-first) |
| `type:vuln` | `vuln-scan` bundle or Dependabot/CodeQL import | Fix |
| `type:pentest` | `pentest` bundle | Fix |
| `type:chore` | Human (upgrades, refactors, migrations) | Spec (light) |

Each issue carries:

- **Labels** for type, app, risk tier and current stage.
- **A status comment** (one comment, edited in place by `set-status`) that shows the stage, links to runs, spec PR, app PRs and findings.
- **Hidden metadata** inside the status comment: `<!-- factory:meta {"app":"shop","tier":1,"repos":[...],"prs":[...],"fingerprint":"..."} -->`. This is machine-readable state; the UI and workflows parse it.

### 5.2 Stage labels (status, not triggers)

```mermaid
stateDiagram-v2
    [*] --> intake
    intake --> spec_drafting: feature / chore
    intake --> fixing: bug / vuln / pentest
    spec_drafting --> spec_review: spec PR opened
    spec_review --> spec_drafting: changes requested
    spec_review --> building: spec PR merged (Gate 1)
    building --> code_review: app PRs opened
    fixing --> code_review: fix PRs opened
    code_review --> building: changes requested
    code_review --> deploying: all PRs merged (Gate 2)
    deploying --> verifying: staging has new version
    verifying --> ready_to_release: no blocking findings
    verifying --> fixing: blocking finding on this change
    ready_to_release --> released: release approved (Gate 3)
    released --> [*]
    intake --> rejected: duplicate / out of scope
    rejected --> [*]
```

Labels are `stage:intake`, `stage:spec-drafting`, … `stage:released`, plus `stage:blocked` and `stage:needs-human` overlays.

**Important rule:** labels *show* status; they do not *drive* the machine. Transitions are driven by explicit events — a human merging a PR, a human approving an environment, a workflow dispatching the next workflow. Reasons:

- Events created with the default `GITHUB_TOKEN` do not trigger other workflows, so label-driven chains silently stop.
- Anyone with triage permission can add labels; approvals must use GitHub's real approval mechanisms (branch protection, environment reviewers).

### 5.3 Where each piece of state lives

| State | Location | Why |
|---|---|---|
| Work item, discussion, status | Factory issue | Visible, searchable, audited by GitHub |
| Spec | `specs/<id>/spec.md` via spec PR | Reviewed and versioned like code |
| Code changes | PRs in app repos | Engineers' normal workflow |
| Run logs, raw outputs | Actions artifacts (retention per org policy) | No storage to manage |
| Findings index, metrics | `factory-data` branch JSON | Readable by the UI with a plain API call |
| Secrets | Factory repo/org secrets, or OIDC roles | Never in files or issues |

No database in v1. If a client later needs long-term analytics, the report workflow can also push JSON to their warehouse.

---

## 6. Orchestration — the workflows

Every stage is a reusable workflow in the engine, called by a thin workflow in the factory repo.

### 6.1 Triggers

| Workflow | Triggered by |
|---|---|
| `intake` | `issues: opened`, `repository_dispatch: jira-intake`, `workflow_dispatch` |
| `spec` | dispatched by `intake`; `workflow_dispatch` ("Run workflow" page, linked from the dashboard); the `/factory spec` command (via `command`) |
| `build` | `pull_request: closed` (merged) on `specs/**` in the factory repo; `workflow_dispatch` |
| `fix` | dispatched by `intake` (bug/vuln/pentest); `workflow_dispatch` |
| `verify` | dispatched by `reconcile` when staging shows the new version; schedule (nightly full scan) |
| `release` | `workflow_dispatch` (Run workflow page); uses environment `production` with required reviewers |
| `reconcile` | `schedule` every 10 min; `repository_dispatch` from optional notify workflows; `workflow_dispatch` |
| `report` | `schedule` weekly; `workflow_dispatch` |
| `pages` | `schedule` every 15 minutes (`snapshot_minutes`), after a `reconcile` run, dashboard file changes; `workflow_dispatch` ("Refresh") |
| `command` | `issue_comment` created, only when the first line starts with `/factory ` (§6.1 below) |
| `setup` | `workflow_dispatch` (Actions, `factory-setup`; modes `apply` and `check`) |

The dashboard starts nothing itself (ADR-041): its buttons open GitHub's Run workflow page, a pre-filled issue form, or copy a `/factory` command (DASHBOARD.md §6).

Commands in issue and pull request comments are read by one workflow, `command`. It accepts a fixed grammar only (first line, a verb, at most one issue number): `spec`, `build`, `revise`, `retry`, `investigate`, `qa`, `stop` and `resume-line`. It acts only for users with write, maintain or admin permission (checked through the API first) and never passes comment text to a model or a shell. Approving a spec is merging the spec pull request (gate 1); promotion is merging the autonomy ladder's pull request (§19.1). Neither is a command. Grammar and per-verb effects: CONTRACTS.md §43.

### 6.2 Chaining

A stage that finishes successfully starts the next one **explicitly**, with a `workflow_dispatch` call made with the job's token from the identity action (§7). `workflow_dispatch` is the one event the built-in token may start, so the chain works in every identity mode. Human gates are the only places the chain pauses.

### 6.3 Concurrency and idempotency

- `concurrency: group: factory-${{ issue_number }}` — one active run per work item; a new run for the same item cancels or queues behind the old one (configurable per stage).
- Every stage checks the current stage label + metadata before acting, so a re-run never duplicates PRs: branches are named deterministically (`factory/<issue>-<slug>`), PRs are looked up before being created, findings are deduplicated by fingerprint.

### 6.4 Reconciler

Because app repos have no factory workflows, the factory learns about merges and deployments by checking. Every 10 minutes `reconcile`:

1. Lists open work items in `code_review`, `deploying`, `verifying`.
2. For each, reads linked PR states (with the identity's token; other repos are skipped with a notice when it cannot reach them) and staging version (`apps[].staging.version_url`).
3. Moves items forward (e.g. all PRs merged → `deploying`; staging shows the merge commit → dispatch `verify`).
4. Flags stuck items (`stage:needs-human` after configurable timeouts).

It is a single, predictable loop; the "Refresh" button in the UI runs it on demand.

---

## 7. Identity and the optional client App

### Identity modes (ADR-040)

Nothing is installed from outside the client's organisation. The repository variable `FACTORY_IDENTITY` picks who the workflows write as, and the `identity` action (`actions/identity`) turns that into one token and one bot login per job:

| `FACTORY_IDENTITY` | The token | Needs | Good for |
|---|---|---|---|
| `github-token` (default, also when unset) | the job's built-in `GITHUB_TOKEN`, limited by the job's `permissions:` | nothing | the factory in the app repo: intake, spec, build, fix, verify, receipts, reports |
| `client-app` | a short-lived token from the client's own GitHub App (below) | secrets `FACTORY_APP_ID`, `FACTORY_APP_PRIVATE_KEY` | several repos, unattended merges, workflow-file changes, Dependabot alerts |
| `client-token` | a token the client owns, such as a service account's fine-grained token | secret `FACTORY_CLIENT_TOKEN` | the same, when the client does not want an App |

- **Fail early, with a reason.** A step that needs something the built-in token cannot do (another repo, workflow files, a ruleset bypass, Dependabot alerts, repository variables, Pages settings) declares it. In `github-token` mode it stops with "This step needs a client identity (...). Set the FACTORY_IDENTITY variable to client-app or client-token, or do this change in Person mode (Claude Code on a developer's machine)." Reading other repos degrades instead where it always did (those repos are skipped with a notice).
- **Who is trusted.** The factory's status comments are believed only from its own login: `github-actions[bot]`, `<app-slug>[bot]`, or the client token's user. The identity action exports it as `FACTORY_BOT_LOGIN`.
- **Trade-off.** Events made by the built-in token do not start other workflows (except `workflow_dispatch`), so the factory dispatches the next stage itself; pull requests it opens do not start CI by themselves (assumptions to verify are in `build/ISSUES.md`).
- **Least privilege holds in every mode.** Agent jobs never hold a write token (agent/publish split); the key and the client token are never visible to a job that runs agent code.

The rest of this section describes the `client-app` mode.

### The client's own App (`client-app` mode)

An optional mode. A client who wants cross-repo work, workflow-file changes or unattended merges can create **their own private App** in their own org, from the manifest in `factory-dev/github-app/manifest.json`, and install it on the repos the factory works on. We never hold their keys, and the App is not part of the default install.

The App is used one way only: **workflows mint a short-lived installation token** (`actions/create-github-app-token`, from the private key in the factory repo's secrets; 1 hour) and the `identity` action hands it to the job. The App has no user sign-in, no callback URL and no webhook: nobody signs in to the dashboard (§9).

- **Permissions.** `factory-dev/github-app/permissions.md` lists every repository permission and event, the lane that needs it and why. A permission change is a breaking change for clients (RELEASE.md). The App never has `administration`, `secrets`, `environments` or `members`: agents cannot change repo settings, secrets or reviewers, and people do those on GitHub.
- **Narrowed workflow tokens.** Every job requests only what it needs with `permission-*` inputs (for example `permission-contents: write`, `permission-pull-requests: write`, `permission-issues: write`) and `repositories:` for the repos it touches. The key is passed only to the token step, never to a job that runs agent code.
- **Installation.** The client selects the factory repo and the app repos. Adding a microservice later means adding it to the installation and to `factory.yml`.
- **Ruleset bypass.** Only for apps whose mode is *Pass on its own* (§19.2); the dashboard's "Stop the line" command (`/factory stop`) also needs the App, because the built-in token cannot write repository variables.
- **Audit.** Agent and publish actions show as `<app-slug>[bot]`. People's decisions show under their own name on GitHub, because they make them there (§9).

---

## 8. Bundle runtime

All stages run bundles the same way through the `bundle-runner` composite action. Full bundle format in [BUNDLES.md](BUNDLES.md).

```mermaid
flowchart TB
    S["Stage workflow<br/>(e.g. build)"] --> L["load-config<br/>validate factory.yml"]
    L --> R["bundle-runner"]
    subgraph BR["bundle-runner steps"]
        R1["1. Resolve bundle + version<br/>(engine core or client override)"]
        R2["2. Validate bundle.yml<br/>and required inputs"]
        R3["3. Prepare workspace<br/>checkout target repos (scoped token)"]
        R4["4. Configure model provider<br/>(OIDC → Bedrock, or API key)"]
        R5["5. Start tools<br/>MCP servers from bundle"]
        R6["6. Run agent runtime<br/>with bundle agents, skills, prompt"]
        R7["7. Run deterministic checks<br/>tests, linters, slop rules"]
        R8["8. Write result.json<br/>+ artifacts"]
        R1 --> R2 --> R3 --> R4 --> R5 --> R6 --> R7 --> R8
    end
    R --> R1
    R8 --> P["Publish<br/>PRs, comments, labels, findings"]
```

### 8.1 Agent runtime

- **Default:** Claude Code CLI in headless mode. Bundles ship Claude Code subagents (`agents/*.md`) and skills (`skills/*/SKILL.md`) that are copied into the job's `.claude/` folder before running. Bedrock and Vertex are supported natively through environment configuration.
- **Adapter interface:** the runner calls `runtime/<name>/run.sh` with a standard environment (`BUNDLE_DIR`, `WORKSPACE`, `INPUT_JSON`, `OUTPUT_DIR`). Adding another harness (e.g. an OpenAI-compatible agent for a client that cannot use Claude) means adding one adapter, not changing bundles' contracts.

### 8.2 Contract between runner and bundle

- **Input:** `input.json` (work item, config slice, previous stage outputs, spec path).
- **Output:** `out/result.json` validated against `schemas/result.schema.json`:

```json
{
  "status": "success | needs_human | failed",
  "summary": "One paragraph for the status comment",
  "changes": [{ "repo": "acme/shop-orders", "branch": "factory/42-coupons", "pr": 118 }],
  "findings": [{ "fingerprint": "...", "severity": "high", "title": "...", "evidence": "artifact://poc-1" }],
  "checks": [{ "name": "unit-tests", "passed": true }],
  "metrics": { "input_tokens": 0, "output_tokens": 0, "cost_usd": 0, "duration_s": 0 },
  "next": "code_review"
}
```

The runner, not the agent, performs side effects that matter (creating PRs, labels, issues). The agent produces changes in the workspace and a result file; the runner validates and publishes them. This keeps write access out of the model's hands.

### 8.3 Limits

Every bundle run has: a max-turns limit, a wall-clock timeout, a token/cost budget (from `budgets`), a max-diff-size policy, and an allowlist of tools. Exceeding any limit ends the run with `needs_human`, never with a partial PR.

---

## 9. Pages dashboard (UI)

The dashboard is a static site on the factory repo's GitHub Pages: the factory floor for **looking** at the board, specs, pull requests, runs, findings, releases, settings and the weekly report. It holds no tokens (ADR-041). Full specification: **[DASHBOARD.md](DASHBOARD.md)**.

Key points:

- **No backend, no sign-in, no API calls.** It reads one same-origin file, `data/snapshot.json`, which `engine-pages` builds with the built-in read-only token (CONTRACTS.md §42) and publishes with each Pages deploy (every 15 minutes, on `workflow_dispatch` and after a reconcile). The page shows "Data as of" and warns when the snapshot is stale.
- **Every action is a handoff to GitHub** (`handoff.js`): a link to the issue, pull request or run; a `/factory <verb> <n>` command copied for the person to paste as a comment; a pre-filled issue form for a new request; or GitHub's own Run workflow page. The person confirms on GitHub, so **GitHub records who decided**.
- **Human decisions** (merge the spec PR, review and merge the app PR, approve a production deployment) happen on GitHub under the person's own account. **Machine work** is started by the `command` workflow or `workflow_dispatch` and runs under the job's token (§7).
- **GitHub enforces permissions.** Branch protection, CODEOWNERS and environment reviewers are the real rules; the `command` workflow also checks write access before acting (§6.1).
- **Settings change through pull requests** on `factory.yml`, so configuration is reviewed and audited. The Settings page shows it read-only and links to GitHub's edit page.
- **Setup** is the `factory-setup` workflow; the Setup page shows its latest result.
- **Optional.** The factory works fully through GitHub itself if the dashboard is unavailable.

---

## 10. Intake integrations

### 10.1 GitHub issues

Issue forms (`.github/ISSUE_TEMPLATE/*.yml`) collect structured fields: app, type, description, acceptance criteria, priority. `intake` parses them.

### 10.2 Jira

- **Jira → factory:** a Jira Automation rule ("when issue moves to *Ready for Factory*") sends a web request to `POST /repos/<org>/<factory>/dispatches` with `event_type: jira-intake` and the issue key, summary and description. The token used is a fine-grained token limited to the factory repo, stored in Jira's automation secrets.
- **Factory → Jira:** workflows comment and transition the Jira issue at key points (spec ready, PRs open, released) using a Jira API token stored as a factory secret.
- The Jira key is stored in the work item metadata; duplicates are rejected by key.

### 10.3 Security tools

- Dependabot and CodeQL alerts in app repos are imported by the `scan` and `sensors` runs (code-scanning alerts with `security-events: read`; Dependabot alerts need a client identity, and are skipped without one) and turned into `type:vuln` work items, deduplicated by fingerprint.
- External pen-test reports (PDF/CSV) can be attached to a `type:pentest` issue; the `intake` bundle extracts individual findings into separate work items.

---

## 11. Runners and sandboxing

| Stage | Default runner | Why |
|---|---|---|
| intake, spec, report | GitHub-hosted (`ubuntu-latest`) | No network access to client systems needed |
| build, fix | GitHub-hosted or client self-hosted | Needs app build tools; client choice |
| verify (scans) | Client self-hosted, label `factory-verify` | Needs to reach staging and internal registries |
| pentest | Client self-hosted, label `factory-pentest`, **ephemeral** | Must reach staging only; isolated |

**Pen-test runner rules:**

- Ephemeral: a fresh VM/container per run, destroyed after.
- Network egress allowlist: staging hosts from `pentest.scope` + the model endpoint. Nothing else.
- Synthetic test data only; never production credentials.
- Destructive actions (data deletion, privilege escalation attempts beyond proof, denial-of-service) are disabled by default and require an explicit, per-run human approval.
- Full traffic and command log saved as an artifact.

On AWS, self-hosted runners can be CodeBuild-hosted GitHub Actions runners or Actions Runner Controller on EKS. Both give ephemeral runners inside the client's VPC.

---

## 12. Model providers

Configured in `factory.yml → models` as **roles**, each pointing at a provider in the client's own account:

```yaml
models:
  writer:   { provider: bedrock, region: eu-west-1, model: "<strong model>", auth: oidc, role_arn_secret: FACTORY_AWS_ROLE_ARN }
  reviewer: { provider: azure-openai, deployment: "<model from a different vendor>" }
  cheap:    { provider: openai-compatible, endpoint_secret: QWEN_ENDPOINT, model: qwen3-coder }
  caps: { per_task_usd: 15, per_feature_usd: 80 }
```

- Bundles ask for `planner` or `worker` (BUNDLES.md): `planner` uses **writer**; `worker` starts on **cheap** and escalates to **writer** after a failed attempt. The `review` bundle uses **reviewer**, which a company rule can require to be a different vendor from the writer (§19.6).
- **OIDC** (`aws-actions/configure-aws-credentials`) means no long-lived cloud keys in GitHub.
- Model calls go from the runner directly to the client's provider; we never proxy them.

---

## 13. Security model

### 13.1 Trust boundaries

```mermaid
flowchart LR
    subgraph Untrusted["Untrusted input"]
        IT["Issue text, Jira text"]
        CODE["Existing code & comments"]
        WEB["Staging responses"]
    end
    subgraph Agent["Agent sandbox (no write secrets)"]
        AG["Agent runtime<br/>reads input, edits workspace"]
    end
    subgraph Runner["Bundle runner (trusted)"]
        VAL["Validate result.json<br/>+ policies"]
        PUB["Publish with the identity token<br/>(branch + PR only)"]
    end
    subgraph Humans["Human gates"]
        H["Spec merge · PR merge · Release approval"]
    end
    IT & CODE & WEB --> AG
    AG -->|"workspace diff + result.json"| VAL
    VAL --> PUB
    PUB --> H
```

### 13.2 Threats and controls

| Threat | Control |
|---|---|
| Prompt injection via issue/Jira/code text | Agent has no write tokens; runner validates outputs against policy (allowed repos, max diff, no CI/secret file edits unless bundle permits); humans review every PR |
| Workflow script injection (`${{ github.event.issue.title }}` in `run:`) | Never interpolate event text into scripts; pass via `env:` only; lint engine workflows with `actionlint` + `zizmor` in CI |
| Over-privileged tokens | The built-in token is limited by each job's `permissions:` block; a client App token is narrowed per job to the permissions and repos needed; agents never get admin, secrets or environments; the dashboard holds no token at all (ADR-041); default `GITHUB_TOKEN` permissions set to `read` |
| Agent merges or deploys itself | The identity has no bypass rights unless the client adds it for *Pass on its own* apps; app repos keep branch protection; production uses environment reviewers |
| Pen test hits the wrong target | Scope allowlist enforced by runner network rules **and** by the bundle; signed `security/pentest-authorization.md` required |
| Secret leakage in logs or PRs | Secret scanning on factory and app repos; runner masks secrets; `slop-guard` blocks PRs that add credentials |
| Comment injection ("Comment and Control") | One workflow listens for comments; it accepts a fixed grammar from people with write access, passes the comment only through environment variables and never to a model as instructions (CONTRACTS.md §43) |
| Supply-chain attack on engine | Engine releases signed; actions pinned by commit SHA; mirror upgrades reviewed via PR |
| Vulnerability details exposed | Findings live in private repos only; never on public Pages; high-severity details limited to `security-team` via restricted issues or GitHub Security Advisories |

### 13.3 Audit trail

Every decision has a GitHub record: who opened the work item, who approved the spec PR, who reviewed and merged each app PR, who approved the release environment, plus every workflow run log. That is the audit story for regulated clients.

---

## 14. Reliability

- **Retries:** transient failures (API rate limits, model timeouts) retry with backoff inside the runner; logical failures go to `needs_human`.
- **Stuck detection:** reconciler flags items with no progress after a per-stage timeout.
- **Partial multi-repo builds:** a feature touching three repos opens PRs in all three or none from that run; if one repo fails, completed branches are kept but PRs stay draft until all succeed.
- **Rate limits:** the reconciler batches GraphQL queries; the snapshot build is a single scheduled run per 15 minutes.

---

## 15. Cost control

- `budgets.per_run_usd` and `budgets.per_month_usd` enforced by the runner from `result.json` metrics; the month total is tracked in `factory-data/metrics/cost.json`.
- Risk tiers decide how much process (and spend) a task gets: tier 0 (trivial) skips the spec, tier 2 gets the full spec + design.
- Planner/worker model split.
- Actions minutes: long-running stages (pentest) on client self-hosted runners.

---

## 16. Observability and metrics

The `report` bundle computes weekly, per app:

| Metric | Definition | Why it matters |
|---|---|---|
| Spec acceptance rate | Spec PRs merged without major rewrite / total | Is the spec bundle useful? |
| Merge rate | Factory PRs merged / opened | Core value signal |
| Rework rate | Lines changed by humans on factory PRs before merge / factory lines | Dex's 50%-rework concern, measured |
| Revert rate | Factory changes reverted within 30 days | Quality over time |
| Time to fix (security) | Finding created → fix merged | What security leads buy |
| Slop-guard hits | Per 1,000 lines | Maintainability trend |
| Cost per merged item | Model + compute cost / merged items | ROI |

Results are written to `factory-data/reports/<YYYY>-W<ww>.json`, shown in the UI, and summarised in a weekly issue comment / Slack message.

Since round 4 the report opens with a **Business view** next to these seven metrics (ADR-042, [ROI.md](ROI.md)): hours saved (merged changes x the client's `report.baseline_minutes`), cost per change (receipt tokens x `report.price`), CVE exposure window (median and p90 days to fix, open count, oldest open), backlog burned, migrations done, DORA (deployment frequency, lead time, change failure rate, time to restore) and controls coverage. Each number is computed only from receipts, issues, PRs, the findings index, release records or values the client set; a missing input gives `n/a` and the reason, never a guess. Contract: CONTRACTS.md section 30.1.

---

## 17. Extensibility

- **New bundle:** add a folder under `bundles/` (engine or client factory repo) with a `bundle.yml`; reference it in `factory.yml`.
- **New intake source:** anything that can send an HTTPS request can create a work item through `repository_dispatch`.
- **New model provider:** add a runtime adapter.
- **New git host (later):** the GitHub-specific parts are isolated in `identity`, `checkout-targets` and `set-status`; GitLab support would replace those, not the bundles.

---

## 18. What is deliberately not in v1

- No custom backend or database.
- No automatic promotion of autonomy: a person always approves moving a kind of work up; only demotion is automatic.
- No GitLab support (ADR-017).
- No production pen testing.
- No air-gapped / GHES package (shape supports it; build when a client pays for it).
- No multi-tenant hosted service run by us.

---

## 19. Governance and operations features

These features come from the dashboard prototype (`lumen-factory-ui/`) and are mapped screen by screen in [UI-FEATURE-MAP.md](UI-FEATURE-MAP.md). All of them stay GitHub-native: configuration in `factory.yml`, state in issues and the `factory-data` branch, work in workflows, enforcement in GitHub rulesets, environments and the client's own cloud permissions.

### 19.1 Autonomy ladder, gates and track record

Each app has an **autonomy mode**:

| Mode | What the factory does | What it opens |
|---|---|---|
| **Watch** | Works every item on the side and keeps its specs and diffs as workflow artifacts; a weekly report compares them with what the team actually shipped | Nothing in app repos |
| **Propose** | Posts specs and draft fixes as comments on the Jira issue / work item | Nothing; people open the PRs |
| **Open PRs** (default) | Opens PRs that stop at every gate | PRs |
| **Pass on its own** | Like Open PRs, but named **kinds of work** with a clean record may pass code review without a person | PRs, some merged by the factory |

```mermaid
flowchart LR
    W["Watch<br/>opens nothing"] -->|"person approves<br/>(30-day report)"| P["Propose<br/>comments only"]
    P -->|"person approves"| O["Open PRs<br/>every gate signed"]
    O -->|"person approves per kind of work<br/>after N clean changes"| A["Pass on its own<br/>for that kind only"]
    A -->|"automatic on revert,<br/>deleted test or failed spot check"| O
```

**Kinds of work** (from intake classification): dependency patch, dependency major, broken CI, bug fix with a failing test, scanner fix, refactoring, feature. Each kind is tracked separately for **normal code** and **critical code** (`apps[].critical_paths`).

**Track record.** The reconciler keeps `factory-data/track-record/<app>.json`: for each kind × code class, the number of *consecutive clean changes*. A change is clean when it merged, was not reverted within 30 days, had no slop-guard block, kept every existing test, and passed any spot check. A revert, a deleted or weakened test, or a failed spot check **resets the count to zero and immediately demotes** that kind one level (from "pass on its own" to "open PRs", from "open PRs" to "propose"). The demotion does not expire: it stays until a person merges the demotion pull request, and closing that pull request does not lift it. Moving back up is only ever the normal promotion pull request.

**Promotion is never automatic.** When a kind reaches its threshold (default 50), the reconciler opens a **control-change PR** on `factory.yml` ("Let bug fixes with a failing test pass code review on their own — 52 clean in a row"). It needs the approvers named for that app's controls (CODEOWNERS on the app's config section, e.g. product owner + AppSec). Company rules can forbid some promotions entirely (e.g. features always reviewed).

**Measured (round 4 T6).** The track record is computed by the scheduled `engine-ladder` workflow from receipts, pull requests and the activity log, per app and kind of work (CONTRACTS.md section 40), with thresholds in `factory.yml` (`ladder.promote`, safe defaults in the engine). It writes `factory-data/ladder/track-record.json`. A promotion is one pull request on `factory.yml` that changes one line (`apps[].autonomy.kinds.<kind>`), carries the numbers and the receipts they came from, and is merged by the people who own that file; the factory never merges it. A revert, a deleted test flagged by slop-guard or a failed spot check lowers a kind at once through a record on `factory-data` that every reader applies, and opens the pull request that makes it permanent. The merge job for "pass on its own" is not built; it needs the client's identity (`ruleset-bypass`).

**Learnings.** Review comments of people with write access on factory pull requests become proposed rules in `.factory/learnings/<topic>.md`, one line each with a link to the comment, in one pull request that a person merges (CONTRACTS.md section 41). Merged rules are added to the prompt of the bundles that write code or specs as an escaped, size-capped "Team rules" block. The files are the client's, in their repo.

**Gates** per app (`apps[].gates`): spec approval, code review, release, production action — each with signers, exceptions ("every change stops here, except dependency updates, CI fixes…"), second-signer rules for critical code, a backup signer and an escalation time. Presets: **Strict** (everything stops at code review and release) and **Standard** (dependency updates and CI fixes skip spec approval from day one).

**Spot checks.** A configurable share of auto-passed changes (e.g. 1 in 10 normal, 1 in 5 for higher-risk kinds) becomes a `type:spot-check` item assigned to a reviewer. A failed spot check demotes the kind and opens a fix item.

**Escalation.** If a gate request waits longer than `escalate_after` working hours, the reconciler re-requests review from the backup signer and notifies them. **Nothing is ever approved by timing out.**

### 19.2 How gates are enforced in GitHub

| Gate | Enforced by |
|---|---|
| Spec approval | Factory repo branch protection on `specs/**` + CODEOWNERS per app |
| Code review | Two **rulesets** on each app repo's default branch (below) |
| Release | Environment `production` with required reviewers |
| Production action | Environment `production-ops` with required reviewers (on-call SRE resolved from PagerDuty, or a named team) |

**App repo rulesets:**

1. **`factory-checks`** — required status checks (CI, slop-guard, verify, hidden tests, scans). **No bypass for anyone**, including the client's factory identity.
2. **`human-review`** — required approvals (1, or 2 via CODEOWNERS on critical paths), dismiss stale approvals. **Bypass list:** the client's factory identity (their own App), only when the app's mode is *Pass on its own*. Without a client identity there is no bypass actor, so everything stays human-merged (ADR-040).

When a change qualifies for auto-pass, a separate **merge job** (no model, deterministic policy code, its own narrowed token) evaluates the rules again from config and track record, writes the decision into the receipt, and merges. Required checks still apply because `factory-checks` has no bypass. Apps that want GitHub itself to guarantee "a person always reviews" simply keep the identity off the `human-review` bypass list; the factory then cannot auto-pass there even by mistake.

A PR labelled `hold-for-review` is never auto-passed.

### 19.3 Hidden tests (holdout repo)

- Each client has a private **holdout repo**, e.g. `acme-factory-holdouts`, with one folder per app and per suite (`payments-api/refunds/…`), each with an `OWNERS` file.
- **Agents never see it.** Agent jobs hold no write token and the sandbox has no route to it. Only the `verify` job — which runs after the agent's job has finished and has no model in it — checks out the holdouts and runs them against the built change.
- Failures send the item back to build with a **generic** message for the agent ("a hidden test about JPY partial refunds failed") and the full assertion visible only to people in the dashboard. This keeps the hidden tests from being learned and gamed.
- The QA team manages suites from the dashboard (PRs on the holdout repo). The `qa` bundle can draft starter tests from the API spec into a holdout PR, from a job that has no access to app repos' write paths.
- Stats (suite pass rates, bugs caught) go to `factory-data/qa/<app>.json`.

### 19.4 Connections, deployments and production operations

**Connections** are declared per app (`apps[].connections`): Jira project, Argo CD apps, Kubernetes namespace, scanners, Sentry, Grafana, PagerDuty, AWS account, LaunchDarkly. Each has a non-secret config entry and a credential in secrets (or an OIDC role). The **"factory may"** column is enforced by that credential's own permissions in the tool (e.g. Argo CD read-only token for production, a deploy-repo-only token for staging), not by instructions.

**Ops runner.** Tools inside the client's network are reached only from a self-hosted runner labelled `factory-ops` (no model runs on it, except the read-only `investigate` bundle). Three workflows use it:

| Workflow | What it does |
|---|---|
| `factory-ops-sync` (every 2–5 min) | Reads Argo CD (apps, sync, health, versions, Rollouts canary steps), Grafana canary metrics, PagerDuty incidents and on-call, Sentry new issues → writes `factory-data/deployments/<app>.json`, `incidents/<app>.json`; creates bug items from Sentry |
| `factory-ops` (dispatch) | Performs an approved **runbook action**: pause or roll back a canary, restart pods, scale, switch a feature flag. Jobs use environment `production-ops`, so the right people must approve each run. Actions marked "agent" in config (e.g. roll back, restart) can run without approval only if they passed their drill |
| `factory-drills` (schedule) | Runs each runbook action against staging and records pass/fail and date; an action whose drill fails loses its "agent may do this" status |

**Incidents.** When PagerDuty opens an incident, `investigate` (read-only access to logs and metrics) writes an analysis and suggests runbook actions as buttons; each button dispatches `factory-ops` and needs approval. "Delete data or backups" and similar are **never** possible because the runner's cloud role has no such permission.

**Production deploys** stay with the client's own GitOps: the release gate's approval lets the release workflow open/merge a PR in the deploy repo (or tag a release) and Argo CD applies it. Agents hold no production credentials.

### 19.5 Receipts, activity log and audit evidence

**Receipt per change** (`receipts/<app>/<pr>.json` on `factory-data`, also summarised in a PR comment):

- what was asked for and who approved the spec,
- which model wrote it and where it ran (e.g. Bedrock eu-west-1), which model reviewed it (vendor),
- tests run, hidden tests passed, scans, slop-guard result,
- what the agent could reach (repos, branch, network, secrets: none) and token expiry,
- cost vs cap, duration,
- the gate decision: who signed, or which auto-pass rule applied and who approved that rule,
- **build provenance attestation** (`actions/attest-build-provenance`) for the built artifact.

Round 4 (T4) adds to the receipt `versions` (engine, bundle name, version and `bundle.yml` hash, prompt hash, model, adapter) and `controls`: the controls the change provides evidence for (SOC 2 CC8.1; ISO/IEC 27001:2022 A 8.32, A 8.25, A 8.29, A 8.15; ITIL 4 change enablement), each with the receipt fields that prove it. The rules are one data file, `engine/schemas/controls.json`; a control is claimed only when its fields have values. The receipt and the evidence zip are attested with the workflow's built-in token (`id-token` and `attestations` write).

**Activity log**: every gate decision, agent action (including refused access requests and removed hidden instructions) and rule change is appended to `factory-data/activity/<yyyy-mm>.jsonl`. The `factory-data` branch is protected by a ruleset: no force pushes, no deletions, only the factory's own identity (the workflow token, or the client's App) may push. Each entry carries the previous entry's hash (`prev`) and its own (`hash`), so edits are detectable (CONTRACTS §14). GitHub's organisation audit log is a second, independent record.

**Evidence export**: dispatch `factory-evidence` (apps, period, sections: gate decisions and spot checks, test and scan results, build signatures, full agent transcripts) → a zip artifact, optionally uploaded to the client's S3 bucket. The zip groups receipts and activity lines by control (`controls/`), has an `AUDITOR.md`, and checks offline with `verify_pack.py` (hashes, activity chain, control pointers). Maps to SOC 2 change-management evidence.

### 19.6 Models

```yaml
models:
  writer:   { provider: bedrock, model: "<claude-model-id>" }       # specs, features, security fixes
  cheap:    { provider: openai-compatible, endpoint_secret: QWEN_URL, model: qwen3-coder }  # first try on simple work
  reviewer: { provider: azure-openai, model: "<other-vendor-model>" } # code review by a different vendor
```

- **Different vendor for review** is a company rule option: the `review` bundle refuses to run with the same vendor that wrote the change.
- **Escalation**: simple kinds of work start on `cheap`; after a failed attempt the runner switches to `writer` and records the switch in the run's check run and the receipt.
- **Caps** per task and per kind (e.g. $15 per task, $80 per feature) and a monthly cap.

### 19.7 Agent safety

- **Untrusted text**: intake strips hidden instructions (invisible characters, HTML comments, "ignore previous instructions"-style blocks) from Jira/issue/Sentry text, keeps the original for people, and logs each removal.
- **Secrets scrubbed before reading**: the runner runs a secret scan on the checkout and removes `.env*`, key files and anything flagged before the agent starts; the agent sees zero secrets.
- **Sandbox network**: build jobs run with egress limited to package mirrors and the model endpoint (self-hosted runners with network policy for clients who require it).
- **Refusals are recorded**: a tool call outside the bundle's allowlist is denied and logged to the activity log.

### 19.8 Stop the line

**Stop the line** is the factory repo's Actions variable `FACTORY_STOP` (any non-empty value). The dashboard's Stop button opens the repository variables page, where a person with admin rights sets it; with a client identity the same can be done by commenting `/factory stop` (the built-in token cannot write variables). Every engine workflow's first job checks the variable and exits with a notice before any token is minted or bundle runs; reconcile and sensors keep reading but change nothing. Restarting is deleting the variable (variables page, or `/factory resume-line`); while the line is stopped the command workflow accepts only `resume-line`. The dashboard shows a red banner while the snapshot says it is stopped.
