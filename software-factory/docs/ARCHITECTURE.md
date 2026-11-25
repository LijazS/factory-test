# Architecture

This document describes every part of the Software Factory in depth. Design principles first, then the components one by one, then cross-cutting concerns (security, reliability, cost, observability).

> Diagrams use Mermaid and render directly on GitHub.

---

## 1. Design principles

1. **GitHub-native, no backend in v1.** GitHub Issues is the database, Actions is the compute, pull requests are the output, branch protection and environments are the approval system. We add no server until something cannot be done without one.
2. **Lights-on.** Agents propose; humans approve at three gates (spec, merge, release). Agents never merge to an app repo and never deploy to production.
3. **Verifiable work first.** Prefer tasks where success can be checked by a machine (a failing test that now passes, a proof-of-concept exploit that now fails, a scanner finding that clears).
4. **Client keeps control.** Code, runners, model credentials and the GitHub App key all live in the client's organisation and cloud.
5. **One central factory repo per client.** App repos stay untouched; the factory reaches them through the client's GitHub App.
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
        APP["Client's private GitHub App"]
        ENG["Engine mirror<br/>(our versioned engine)"]
    end

    subgraph ClientCloud["Client cloud / network"]
        RUN["Self-hosted runners<br/>(verify + pentest)"]
        STG["Staging environment"]
        PRD["Production"]
        LLM["Model provider<br/>(Bedrock / Vertex / API)"]
    end

    JIRA["Jira (optional)"]
    HELP["Sign-in helper<br/>(client cloud)"]
    DASH["Dashboard users<br/>(browser)"]
    DASH -->|"Sign in with the App"| HELP
    DASH -->|"user token via App"| FR
    SCN["Scanners & pentest engines<br/>(inside runner images)"]

    JIRA -->|"automation webhook"| FR
    PO --> FR
    DEV --> AR1 & AR2 & AR3
    RM --> FR
    FR -->|"uses"| ENG
    FR -->|"App token"| APP
    APP -->|"branches, PRs"| AR1 & AR2 & AR3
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
    FR -->|"PRs via GitHub App"| A1 & A2 & A3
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
│   ├── app-token/              # wraps actions/create-github-app-token, scoped per job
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
│   │   ├── factory-auth-helper.yml # deploys the dashboard sign-in helper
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
| `spec` | dispatched by `intake`; `workflow_dispatch` from UI ("Regenerate spec"); `issue_comment` command `/factory spec` |
| `build` | `pull_request: closed` (merged) on `specs/**` in the factory repo; `workflow_dispatch` |
| `fix` | dispatched by `intake` (bug/vuln/pentest); `workflow_dispatch` |
| `verify` | dispatched by `reconcile` when staging shows the new version; schedule (nightly full scan) |
| `release` | `workflow_dispatch` from UI or issue command; uses environment `production` with required reviewers |
| `reconcile` | `schedule` every 10 min; `repository_dispatch` from optional notify workflows; `workflow_dispatch` ("Refresh") |
| `report` | `schedule` weekly; `workflow_dispatch` |
| `pages` | engine version or `dashboard` config change; `workflow_dispatch` |
| `setup` | `workflow_dispatch` from the dashboard setup wizard |
| `auth-helper` | `workflow_dispatch` from the setup wizard; re-run to rotate the client secret |
| `selftest` | `workflow_dispatch` ("Test connection" in dashboard settings) |

Every `workflow_dispatch` accepts a `request_id` input that the run puts in its name, so the dashboard can find the run it just started.

Commands in issue comments (`/factory spec`, `/factory build`, `/factory retry`, `/factory cancel`) are accepted only from users with `write` permission on the factory repo; the workflow checks this through the API before acting.

### 6.2 Chaining

A stage that finishes successfully starts the next one **explicitly**, using `gh workflow run` with a GitHub App token (events from an App token do trigger workflows). Human gates are the only places the chain pauses.

### 6.3 Concurrency and idempotency

- `concurrency: group: factory-${{ issue_number }}` — one active run per work item; a new run for the same item cancels or queues behind the old one (configurable per stage).
- Every stage checks the current stage label + metadata before acting, so a re-run never duplicates PRs: branches are named deterministically (`factory/<issue>-<slug>`), PRs are looked up before being created, findings are deduplicated by fingerprint.

### 6.4 Reconciler

Because app repos have no factory workflows, the factory learns about merges and deployments by checking. Every 10 minutes `reconcile`:

1. Lists open work items in `code_review`, `deploying`, `verifying`.
2. For each, reads linked PR states (via App token) and staging version (`apps[].staging.version_url`).
3. Moves items forward (e.g. all PRs merged → `deploying`; staging shows the merge commit → dispatch `verify`).
4. Flags stuck items (`stage:needs-human` after configurable timeouts).

It is a single, predictable loop; the "Refresh" button in the UI runs it on demand.

---

## 7. GitHub App

Each client creates **their own private App** from our manifest ([examples/github-app-manifest.json](../examples/github-app-manifest.json)), using the dashboard's setup wizard. We never hold their keys.

The same App is used in **two ways**:

| | Installation token | User token |
|---|---|---|
| Acts as | The App ("Acme Factory[bot]") | A signed-in person, "via Acme Factory" |
| Used by | Factory workflows (agent work) | The Pages dashboard (human decisions, settings) |
| Created by | `actions/create-github-app-token` in a job, from the private key in secrets | "Sign in with Acme Factory" + the sign-in helper, from the client secret |
| Can do | What the job's narrowed permissions allow, on listed repos | App permissions ∩ the person's own GitHub access |
| Lifetime | 1 hour | 8 hours (refreshable) |

**Repository permissions:**

| Permission | Level | Used by workflows (agents) | Used by dashboard (people) |
|---|---|---|---|
| Metadata | Read | ✓ | ✓ |
| Contents | Read & write | Branches, commits | Spec edits, config PRs |
| Pull requests | Read & write | Open/update PRs | Reviews, merges |
| Issues | Read & write | Status comments, findings | Requests, triage |
| Checks / Commit statuses | Read | Read CI results | Show CI results |
| Actions | Read & write | Dispatch next stage | Start stages, cancel/re-run |
| Deployments | Read & write | Read staging state | Approve production deployments |
| Environments | Read & write | — | Set release reviewers |
| Secrets | Read & write | — | Add/rotate secrets (admins) |
| Administration | Read & write | — | Branch protection, setup (admins) |
| Pages | Read & write | Deploy dashboard | Pages settings (admins) |
| Workflows | Read & write | **Only** the migration bundle, when enabled | — |

**Organisation permissions:** Members: read (team membership for roles).

- **Narrowed workflow tokens:** every job requests only what it needs with `permission-*` inputs (e.g. `permission-contents: write`, `permission-pull-requests: write`, `permission-issues: write`) and `repositories:` for the repos it touches. Agent jobs never carry admin, secrets or environment permissions — those exist in the App only so signed-in admins can use them from the dashboard.
- **User authorisation:** the manifest sets the dashboard URL as the callback URL; user-token expiry stays on (GitHub's default for new Apps). People authorise the App once, on first sign-in.
- **Sign-in helper:** a ~40-line function in the client's cloud that holds the client secret and exchanges/refreshes user tokens ([examples/auth-helper/handler.mjs](../examples/auth-helper/handler.mjs)). Deployed by the `factory-auth-helper` workflow during setup.
- **Webhooks:** off. No server receives events.
- **Installation:** the client selects the factory repo and the app repos. Adding a microservice later = add it to the installation + `factory.yml`.
- **Audit:** agent actions show as the App; dashboard actions show as the person "via" the App.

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

The dashboard is a static site on the factory repo's GitHub Pages, and **every factory action can be done from it**: setup, requests, specs, builds, code review and merge, scans, pen tests, findings triage, releases, settings, secrets and engine upgrades. Full specification: **[DASHBOARD.md](DASHBOARD.md)**.

Key points:

- **No backend.** It calls the GitHub API directly from the browser with the signed-in person's token.
- **Human decisions use the person's token** (approve/merge spec PRs, approve/merge app PRs, approve production deployments), so GitHub records who decided. **Machine work is dispatched** to factory workflows, which use the App token.
- **GitHub enforces permissions.** The UI hides what a person cannot do, but branch protection, CODEOWNERS and environment reviewers are the real rules.
- **Settings change through pull requests** on `factory.yml`, so configuration is reviewed and audited.
- **Sign-in:** "Sign in with Acme Factory" — the same GitHub App the factory uses, acting on behalf of the person, through a tiny sign-in helper in the client's cloud (§7). A pasted token remains as break-glass access.
- **Updates by polling** with conditional requests; no push channel is needed.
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

- Dependabot and CodeQL alerts in app repos are imported by the nightly `verify` run (via the App token) and turned into `type:vuln` work items, deduplicated by fingerprint.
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

Configured in `factory.yml → model`:

```yaml
model:
  provider: bedrock            # bedrock | vertex | anthropic | openai-compatible
  region: us-east-1
  auth: oidc                   # oidc (recommended) | secret
  role_arn_secret: FACTORY_AWS_ROLE_ARN
  models:
    planner: <strong model id>     # spec, design, pentest planning
    worker:  <fast model id>       # coding slices, scans triage
```

- **OIDC** (`aws-actions/configure-aws-credentials`) means no long-lived cloud keys in GitHub.
- **Two model roles** (planner, worker) let clients balance quality and cost.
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
        PUB["Publish with App token<br/>(branch + PR only)"]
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
| Over-privileged tokens | Per-job App tokens narrowed to the permissions and repos needed (agents never get admin/secrets/environments); dashboard user tokens capped by the person's own access; default `GITHUB_TOKEN` permissions set to `read` |
| Agent merges or deploys itself | App lacks bypass rights; app repos keep branch protection; production uses environment reviewers |
| Pen test hits the wrong target | Scope allowlist enforced by runner network rules **and** by the bundle; signed `security/pentest-authorization.md` required |
| Secret leakage in logs or PRs | Secret scanning on factory and app repos; runner masks secrets; `slop-guard` blocks PRs that add credentials |
| Supply-chain attack on engine | Engine releases signed; actions pinned by commit SHA; mirror upgrades reviewed via PR |
| Vulnerability details exposed | Findings live in private repos only; never on public Pages; high-severity details limited to `security-team` via restricted issues or GitHub Security Advisories |

### 13.3 Audit trail

Every decision has a GitHub record: who opened the work item, who approved the spec PR, who reviewed and merged each app PR, who approved the release environment, plus every workflow run log. That is the audit story for regulated clients.

---

## 14. Reliability

- **Retries:** transient failures (API rate limits, model timeouts) retry with backoff inside the runner; logical failures go to `needs_human`.
- **Stuck detection:** reconciler flags items with no progress after a per-stage timeout.
- **Partial multi-repo builds:** a feature touching three repos opens PRs in all three or none from that run; if one repo fails, completed branches are kept but PRs stay draft until all succeed.
- **Rate limits:** App installation tokens get higher API limits than user tokens; the reconciler batches GraphQL queries.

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

Results are written to `factory-data/metrics/`, shown in the UI, and summarised in a weekly issue comment / Slack message.

---

## 17. Extensibility

- **New bundle:** add a folder under `bundles/` (engine or client factory repo) with a `bundle.yml`; reference it in `factory.yml`.
- **New intake source:** anything that can send an HTTPS request can create a work item through `repository_dispatch`.
- **New model provider:** add a runtime adapter.
- **New git host (later):** the GitHub-specific parts are isolated in `app-token`, `checkout-targets` and `set-status`; GitLab support would replace those, not the bundles.

---

## 18. What is deliberately not in v1

- No custom backend or database.
- No auto-merge, ever, in app repos.
- No production pen testing.
- No air-gapped / GHES package (shape supports it; build when a client pays for it).
- No multi-tenant hosted service run by us.
