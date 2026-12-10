# Decisions

Architecture decision records (ADRs). Each records what we chose, what else we considered, and why. Status is **Decided**, **Open** (needs input before or during the build), or **Deferred** (not needed for v1).

Use this file to make and revisit decisions. When a decision changes, add a new ADR that supersedes the old one instead of editing history.

| # | Decision | Status |
|---|---|---|
| 001 | GitHub-native, no backend in v1 | Decided |
| 002 | One central factory repo per client | Decided |
| 003 | Issues as state store; labels show status, events drive transitions | Decided |
| 004 | Spec approval = merging a spec PR | Decided |
| 005 | Release approval = GitHub environment reviewers | Decided |
| 006 | Each client creates their own private GitHub App | Superseded by 040 |
| 007 | Engine distributed as a mirror in the client org | Decided (revisit with ADR-014) |
| 008 | Claude Code headless as default agent runtime, behind an adapter | Decided |
| 009 | Bring-your-own model, OIDC auth | Decided |
| 010 | Runner publishes; agents never hold write tokens | Decided |
| 011 | Reconciler polling instead of app-repo webhooks | Decided |
| 012 | UI sign-in: token paste v1, OAuth helper v2 | Superseded by 019 |
| 013 | Default pen-test engine | Open |
| 014 | Business model | Open |
| 015 | Which bundle ships first | Provisional: build with the feature loop, sell the security loop (CVE in, verified fix out) |
| 016 | Air-gapped / GitHub Enterprise Server | Deferred |
| 017 | GitLab / Bitbucket support | Deferred |
| 018 | Dashboard is a full control surface, still backend-free | Decided |
| 019 | Dashboard signs in with the factory's own GitHub App | Superseded by 041 |
| 020 | Autonomy ladder: kinds of work may pass code review on their own | Decided |
| 021 | Hidden tests live in a separate holdout repo agents cannot read | Decided |
| 022 | In-network tools (Argo CD, Grafana, PagerDuty…) via an ops runner and snapshots | Decided |
| 023 | Receipts and a hash-chained activity log on a protected branch | Decided |
| 024 | Stop the line = repository variable + cancel runs | Decided |
| 025 | Approving directly inside Slack | Deferred |
| 026 | Build in `factory-dev/` inside this repo, four parts (engine, dashboard, github-app, template) until the Phase 7 split | Decided |
| 027 | Dashboard hosting on each GitHub plan: public data-free shell by default, client-hosted option | Decided |
| 028 | Development layout: engine reusable workflows in root `.github/workflows/engine-*.yml`; actions referenced by local path | Decided |
| 029 | Dashboard v0 is plain HTML and ES modules, no framework or build step | Decided (revisit at v1) |
| 030 | Phase 2 builds inside the factory repo only; other repos wait for the App in Phase 3 | Decided |
| 031 | App tokens per job with GITHUB_TOKEN fallback; one PR per repo via a matrix; reconciler owns merge/deploy/stuck transitions | Partly superseded by 040 (tokens); matrix and reconciler stand |
| 032 | Factory review posts COMMENT reviews only; humans approve | Decided |
| 033 | Phase 4: scanners on hosted runners by default (pinned installs), findings index on factory-data, rescan closes findings, no model triage yet | Decided |
| 034 | Sensors poll hourly from a scheduled workflow (no webhooks, no server); opt-in per app; proof section on every factory PR | Decided |
| 035 | Pen tests: merged-and-reviewed authorization file, iptables egress lock on the runner, PoC-or-drop, manual start only, both engines behind one adapter | Decided |
| 036 | Phase 6: gate 3 is a GitHub environment; production actions only via named runbooks; metrics computed from GitHub + factory-data; ops integrations deferred | Decided |
| 037 | Phase 7: package script + tag-driven release with attestations; FACTORY_STOP variable stops the line; setup and settings changes only via PRs | Decided |
| 038 | App permissions added: security alerts (read), variables, pages, workflows — not administration; each tied to a lane | Superseded by 040 (applies only to the optional client-app mode) |
| 039 | Private engine copy read with a contents:read App token; dashboard custom domain recommended, not required; PentAGI is the default pen-test engine | Part 1 superseded by 040; parts 2–3 stand |
| 040 | No outside identity: built-in token by default, Person mode for workflow files, client's own identity optional | Decided (owner, 2026-12-10) |
| 041 | Dashboard holds no tokens: reads a published snapshot, actions hand off to GitHub | Decided (owner, 2026-12-10) |
| 042 | Trust-first positioning: evidence packs, business report, modernization lanes first, delivered as a UST accelerator | Decided (owner, 2026-12-10) |
| 043 | Remove the CI migration lane | Decided (owner, 2026-12-10) |

---

## ADR-001 — GitHub-native, no backend in v1

**Context.** We want fast setup, low cost, and a strong privacy story.

**Options.**
1. GitHub-native: Issues + Actions + PRs + Pages.
2. Our own SaaS backend + database + web app.
3. Self-hosted platform (Kubernetes chart) in the client's cloud.

**Decision.** Option 1.

**Why.** Clients already trust and pay for GitHub; approvals, audit, permissions and compute exist there. No servers for us to run or secure. Code never passes through us.

**Trade-offs.** Polling instead of real-time; limited query power over history; UI sign-in is awkward (ADR-012). Revisit when a paying client needs analytics or real-time features GitHub cannot provide.

---

## ADR-002 — One central factory repo per client

**Context.** Apps may be a monorepo or many microservice repos; clients have several apps.

**Options.**
1. Add factory workflows into every app repo.
2. One central factory repo that reaches app repos through a GitHub App.

**Decision.** Option 2.

**Why.** App repos stay untouched (no CI changes, no reviews needed from every team to adopt). One place for issues, specs, config, dashboard and audit. Microservices and monorepos are the same config shape.

**Trade-offs.** The factory cannot react instantly to app-repo events (ADR-011). Cross-repo permissions must be granted through the App.

---

## ADR-003 — Issues as state; labels show status; events drive transitions

**Context.** We need a state store and a state machine without a database.

**Decision.** Each work item is a factory issue. Stage labels and a single editable status comment (with hidden JSON metadata) show status. Transitions happen only on explicit events: human merges, environment approvals, or a workflow dispatching the next workflow with an App token.

**Why.** Issues are visible, searchable and audited. Labels alone are unsafe as triggers: anyone with triage rights can add them, and label changes made with the default `GITHUB_TOKEN` do not trigger other workflows, which makes chains silently stop.

**Trade-offs.** Metadata in a comment is less structured than a DB row; mitigated by a JSON schema and a single writer (`set-status` action).

---

## ADR-004 — Spec approval = merging a spec PR

**Options.**
1. Human adds a `spec-approved` label.
2. Spec committed as a PR in the factory repo; merge = approval.
3. Approval button in UI that writes to a database.

**Decision.** Option 2, with `CODEOWNERS` on `specs/**` and branch protection requiring an approving review.

**Why.** GitHub enforces who can approve; review comments live on the spec; the spec is versioned like code; the merge event is a reliable trigger for `build`.

---

## ADR-005 — Release approval = GitHub environment reviewers

**Decision.** The `release` workflow job targets environment `production` with required reviewers. The workflow pauses until approved.

**Why.** Native, audited, supports multiple approvers and wait timers. No custom approval system.

---

## ADR-006 — Each client creates their own private GitHub App

**Options.**
1. One public App owned by us, installed by all clients.
2. Each client creates a private App from our manifest.

**Decision.** Option 2.

**Why.** With option 1 we would hold a private key that can write to every client's code — a security liability and a sales blocker. With option 2 the key never leaves the client's org.

**Trade-offs.** Slightly more setup (one click with a manifest). We cannot see installations centrally — which is a feature for clients.

---

## ADR-007 — Engine distributed as a mirror in the client org

**Context.** Private reusable workflows can only be called from repos in the same organisation/enterprise, not across organisations.

**Options.**
1. Public engine repo (open source / open-core), called directly.
2. Private engine mirrored into each client org; updates arrive as reviewed PRs.
3. Copy engine files into each factory repo.

**Decision.** Option 2 for v1.

**Why.** Keeps the engine private (commercial), gives clients control over upgrades, and works the same way for future air-gapped installs. Option 3 makes upgrades painful.

**Revisit** if ADR-014 lands on open-core — then option 1 becomes simplest.

---

## ADR-008 — Claude Code headless as default runtime, behind an adapter

**Decision.** Bundles ship Claude Code subagents and skills; the runner invokes the CLI in headless mode. A `runtime/<name>/run.sh` adapter contract allows other harnesses.

**Why.** Mature agent harness, supports Bedrock and Vertex, matches the team's existing skills. The adapter keeps us from being locked in and lets clients with other model policies participate.

---

## ADR-009 — Bring-your-own model, OIDC auth

**Decision.** `factory.yml → models` maps roles (writer, reviewer, cheap) to providers and model IDs; bundles ask for planner (writer) or worker (cheap, escalating to writer). Cloud providers authenticate with OIDC; API keys only when no OIDC option exists.

**Why.** Clients keep data and contracts with their model provider; no long-lived keys in GitHub; we never proxy model traffic.

---

## ADR-010 — The runner publishes; agents never hold write tokens

**Decision.** Agents work in a local workspace and write `result.json`. The trusted runner validates against bundle permissions and policies, then creates branches/PRs/issues with a scoped App token.

**Why.** Limits damage from prompt injection or a misbehaving model; makes policies enforceable in one place.

---

## ADR-011 — Reconciler polling instead of app-repo webhooks

**Options.**
1. Webhook server receiving App events.
2. Small notify workflow in every app repo.
3. Scheduled reconciler in the factory repo (+ optional notify workflows).

**Decision.** Option 3.

**Why.** No server (ADR-001), no mandatory app-repo changes (ADR-002). 10-minute delay is acceptable for a lifecycle measured in hours/days. A "Refresh" button covers impatience.

---

## ADR-012 — UI sign-in

**Status.** Superseded by ADR-019.

**Context.** Pages is static; the OAuth code→token exchange needs a client secret.

**Decision.** v1: fine-grained personal access token pasted into the UI, stored in `sessionStorage`. v2: "Sign in with GitHub" via a tiny token-exchange function the client deploys (Cloudflare Worker / Lambda), using their own GitHub App's user authorization.

**Why.** v1 has zero infrastructure and is fine for pilots with technical users. v2 is needed before wider rollout.

---

## ADR-013 — Default pen-test engine (Decided 2026-12-08: PentAGI default, Strix optional; see ADR-039)

**Options.** Strix (Apache-2.0, web/API, PoC per finding, CI/GitHub/Jira integrations); PentAGI (MIT, broader, self-hosted, heavier); own agents + Kali MCP toolset.

**Evidence so far.** Results swing with target, model and configuration: Strix reportedly scored very high on one web benchmark (not independently reproduced) but confirmed far fewer issues than PentAGI in one independent single-run test on an authenticated API using the same model.

**How to decide.** Run both against OWASP Juice Shop and one real staging app, with the model the client will use. Compare confirmed findings, false positives, time, cost. Keep the bundle engine-agnostic either way.

**Avoid.** ARTEX: original repo withdrawn after misuse in real attacks, AGPL-3.0 licence, and it would alarm enterprise security teams.

---

## ADR-014 — Business model (Open)

**Options.**
1. **Licensed product:** annual licence per app or per repo; premium bundles extra.
2. **Outcome pricing:** per verified fix merged, or "backlog reduction" subscriptions.
3. **Managed service:** we (or a services firm) operate the factory for the client; the factory is internal leverage.
4. **Open-core:** engine + basic bundles free; paid governance, dashboard, premium bundles, support.

**Key question to answer with 5+ buyer interviews:** "Would you pay for verified fix PRs with an audit trail, or assemble plugins yourself?"

**Impacts:** ADR-007 (distribution), pricing page, what we build first (ADR-015).

---

## ADR-015 — Which bundle ships first (Provisional)

**Options.**
1. Full feature loop (intake → spec → dev) — the headline vision.
2. Security loop (vuln-scan → sec-fix + slop-guard) — easiest to verify and sell.
3. Pipeline migration — already partially built.

**Recommendation.** Build the **framework** with the feature loop for dogfooding (it exercises every component), but **sell** the security loop first, because its results are machine-verifiable and the buyer (security lead) has budget and a backlog.

**Provisional decision (Phase 0, Dec 2026).** Take the recommendation; the first loop to sell is the security loop, starting with "CVE in, verified fix out" (SELF-RUNNING.md, Phase 4b). Taken during the approved overnight build; the owner confirms or changes it.

---

## ADR-016 — Air-gapped / GHES (Deferred)

Shape already supports it (mirror, self-hosted runners, local models through an OpenAI-compatible adapter). Build when a paying regulated client requires it.

## ADR-017 — Other git hosts (Deferred)

GitHub-specific code is isolated in `app-token`, `checkout-targets`, `set-status`. Revisit on demand.

---

## ADR-018 — Dashboard is a full control surface, still backend-free

**Context.** Clients want to run the whole lifecycle from one screen, not jump between GitHub, Jira and the terminal.

**Options.**
1. Read-only dashboard; actions happen in GitHub.
2. Full control from the dashboard, calling the GitHub API directly with the person's token.
3. Full control through our own backend.

**Decision.** Option 2. Specified in [DASHBOARD.md](DASHBOARD.md).

**Why.** One place to work, with no server to run. Human approvals made with the person's own token keep GitHub's audit trail accurate, and GitHub keeps enforcing every permission. Machine work is dispatched to workflows so the App token never reaches a browser.

**Trade-offs.** Polling instead of push; a handful of steps must still happen on github.com (creating/installing the App, creating a token, uploading images); browser-side security (XSS, token storage) needs care — see DASHBOARD.md §9.

---

## ADR-019 — Dashboard signs in with the factory's own GitHub App

**Status.** Decided. Supersedes ADR-012.

**Context.** People should not have to create personal tokens, and every click in the dashboard should be attributed to the person who made it.

**Options.**
1. Personal tokens pasted into the dashboard.
2. A second, separate OAuth app for the dashboard.
3. The same factory GitHub App, issuing *user access tokens* through "Sign in with Acme Factory".

**Decision.** Option 3, with a ~40-line sign-in helper in the client's cloud for the code exchange and refresh. A pasted token stays as break-glass access; a temporary setup token is used only during first-time setup.

**Why.** One App to create, install and govern. User tokens are limited to what both the App and the person may do, and GitHub's audit log shows "person via Acme Factory". No personal tokens to manage. Roles come from normal GitHub access and teams.

**Trade-offs.** The App needs admin-level permissions (secrets, environments, administration, Pages) for admins using the dashboard; mitigated by narrowing every workflow job's installation token so agents never hold them. A small helper must be deployed (by a workflow, during setup). Revisit if GitHub allows the code exchange from a browser without a secret.

---

## ADR-020 — Autonomy ladder: kinds of work may pass code review on their own

**Status.** Decided. Relaxes the earlier "no auto-merge, ever" rule.

**Context.** The prototype shows that most value comes from low-risk work (dependency patches, CI fixes, bug fixes with a failing test, scanner fixes) flowing without waiting for a person, while features and critical code always get reviewed.

**Decision.** Per app: Watch → Propose → Open PRs → Pass on its own. Per kind of work and code class, a consecutive clean-change count. Promotion needs a person to approve a control-change PR; demotion is automatic on a revert, deleted test or failed spot check. Enforcement: two rulesets on app repos — required checks with **no bypass**, and required review with the factory App as the **only** bypass actor, used by a deterministic merge job. Spot checks sample auto-passed changes. Details: ARCHITECTURE §19.1–19.2.

**Why.** Earns autonomy from evidence, keeps every check mandatory, and lets a client keep GitHub-level "always reviewed" by not granting the bypass.

**Trade-offs.** The auto-pass decision for review is enforced by factory code (not by GitHub) when the bypass is granted; mitigated by a separate model-free merge job, receipts, spot checks and the activity log.

---

## ADR-021 — Hidden tests in a separate holdout repo

**Decision.** A private holdout repo per client; agent jobs never receive a token that can read it; only the model-free `verify` job runs it. Failures reach the agent only as a generic message.

**Why.** Tests the agent can read can be gamed. Repository-scoped App tokens make "the agent can't see it" a GitHub permission, not an instruction.

---

## ADR-022 — In-network tools through an ops runner and snapshots

**Context.** Argo CD, Kubernetes, Grafana, PagerDuty and internal scanners are not reachable from a browser or from GitHub-hosted runners, and their credentials must not reach browsers.

**Decision.** A self-hosted `factory-ops` runner in the client's network runs `ops-sync` (reads tools, writes JSON snapshots to `factory-data`), `factory-ops` (approved runbook actions via environment `production-ops`) and `factory-drills`. The dashboard reads snapshots and dispatches actions.

**Why.** No backend, credentials stay in the client network, every production action is an approved, logged workflow run.

**Trade-offs.** Data is minutes old, not live; acceptable for canary steps measured in minutes. A tighter loop would need a backend (revisit if clients need it).

---

## ADR-023 — Receipts and hash-chained activity log

**Decision.** A receipt per change and an append-only, hash-chained JSONL activity log on the `factory-data` branch, protected so only the App can push and nothing can be force-pushed or deleted. Build provenance attestations for artifacts. `factory-evidence` exports audit packs.

**Why.** Auditors get one place to look; tampering is detectable; GitHub's org audit log remains an independent record.

---

## ADR-024 — Stop the line

**Decision.** Repository Actions variable `FACTORY_STOP`, checked at the start of every job and between agent steps, plus cancelling running runs.

**Why.** Takes effect within seconds without a config PR, and is itself logged.

---

## ADR-025 — Approving directly inside Slack (Deferred)

**Context.** The prototype mentions approving in Slack. Slack's interactive buttons call an HTTPS endpoint.

**Decision (for now).** Slack messages link to the dashboard / GitHub review; approval happens there. Later: extend the sign-in helper with a Slack interaction endpoint that maps the Slack user to their GitHub user and submits the review **as them** using a user token they previously granted.

---

## ADR-026 — Where the build code lives

**Status.** Decided
**Context.** PLAN Phase 0 calls for one repo holding the engine and a factory folder, split in Phase 7. The design docs and agent instructions live in this repo.
**Options.** 1. Build in a `factory-dev/` folder in this repo. 2. Start a separate `factory-dev` repo now.
**Decision.** Option 1, with four separate folders: `engine/`, `dashboard/` (Pages), `github-app/` (manifest and sign-in helper) and `template/` (client factory repo). At Phase 7, `engine`, `dashboard` and `github-app` ship as `factory-engine`, and `template` as `factory-template`. CI/CD and release SOPs: RELEASE.md.
**Why.** Agents see the design docs, plan, progress and ADRs next to the code; one repo to push.
**Trade-offs.** The repo mixes docs and code until Phase 7; revisit then, when the engine and template are split out.

---

## ADR-027 — Dashboard hosting on each GitHub plan

**Status.** Decided
**Context.** Restricting who can open a Pages site needs GitHub Enterprise Cloud. On Team the site is published from a private repo but anyone with the URL can reach it; GitHub Free organisations can publish Pages only from public repos.
**Options.** 1. Require Enterprise Cloud. 2. Treat the dashboard as a public, data-free shell everywhere. 3. Let clients host the same static build themselves.
**Decision.** 2 by default, 3 as an option. The built site holds only the app and public `config.json` values (DASHBOARD.md rule 4). All data loads after sign-in, with the person's own GitHub token, so GitHub's permissions decide what each person sees. The factory repo always stays private.

| Client plan | Default hosting | Who can open the site |
|---|---|---|
| Enterprise Cloud | Pages, privately published | Only people with read access to the factory repo |
| Team | Pages from the private factory repo | Anyone with the URL sees a sign-in screen; no data without a valid token |
| Free (organisation) | Client-hosted build (option 3) | Depends on their host; Pages would need a public repo, which we don't allow |
| Any, no public URL wanted | Client-hosted build: Cloudflare Pages, Azure Static Web Apps or an internal web server behind company login | Their own access control |

**Why.** Works on every plan without a backend of ours, and the security comes from GitHub sign-in, not from hiding the URL.
**Trade-offs.** On Team the URL is discoverable; that is acceptable only while rule 4 holds, so a CI check must fail if anything other than the app files and `config.json` is in the build. Client-hosted builds need the sign-in helper's allowed origin set to their host.

---

## ADR-028 — Development layout for engine workflows and actions

**Status.** Decided
**Context.** GitHub only runs or calls workflows from the repo root `.github/workflows/`, so reusable workflows can't live under `factory-dev/engine/`. Inside a reusable workflow, a local action path resolves against the caller's checkout.
**Options.** 1. Keep workflow sources in `factory-dev/engine/` and generate root copies. 2. Keep engine reusable workflows in the root with an `engine-` prefix, and reference actions as `./factory-dev/engine/actions/<name>`.
**Decision.** Option 2. The dogfood caller `.github/workflows/factory-intake.yml` runs them in this repo. At release, the pipeline moves `engine-*.yml` to `factory-engine/.github/workflows/` (dropping the prefix) and rewrites action paths to `<org>/factory-engine/actions/<name>@<tag>` (RELEASE.md).
**Why.** No generated copies to keep in sync; works with plain GitHub features.
**Trade-offs.** One rewrite step at release; covered by the release dry run.

---

## ADR-029 — Dashboard v0 without a framework

**Status.** Decided (revisit at dashboard v1)
**Context.** DASHBOARD.md §10 suggests Vite, React and TypeScript. The build machine has no package registry access, and v0 is read-only.
**Options.** 1. Vite + React as planned. 2. Plain HTML, CSS and ES modules, reusing the prototype's `app.css`.
**Decision.** Option 2 for v0: no dependencies, no build step, logic in small modules tested with `node --test`. Markdown is rendered by a small escaping renderer (no raw HTML).
**Why.** Works offline, deploys as-is to Pages or any static host (ADR-027), easy to read.
**Trade-offs.** More hand-written UI code; at v1 (gate actions) decide again whether React earns its weight.

---

## ADR-030 — Phase 2 builds inside the factory repo

**Status.** Decided
**Context.** Writing to other repos needs the factory GitHub App (Phase 3). Phase 2's goal is a reviewed PR with tests.
**Decision.** In Phase 2 the dev and bugfix bundles work on app code inside the factory repo (dogfood), using `GITHUB_TOKEN`. An app repo that isn't the current repo ends with `needs_human` and a clear reason.
**Why.** Proves the build loop end to end without the App.
**Trade-offs.** Multi-repo checkout, scoped App tokens and per-repo PRs arrive in Phase 3.

---

## Decision log template

```markdown
## ADR-0XX — Title

**Status.** Proposed | Decided | Superseded by ADR-0YY
**Context.** What problem, what constraints.
**Options.** 1. … 2. … 3. …
**Decision.** Which option.
**Why.** The deciding reasons.
**Trade-offs.** What we give up; when to revisit.
```

## ADR-031 — Phase 3 shape: per-job App tokens, matrix per repo, reconciler

**Context.** Phase 3 must change several repos for one work item and track merges without app-repo changes.
**Decision.** Each writing job mints a scoped token from the client's App (`actions/create-github-app-token`), falling back to `GITHUB_TOKEN` when no App is set. Builds run one matrix leg per repo, each opening one PR; a link job ties siblings together. A scheduled `reconcile` workflow moves items through reviewing, deploying and done, marks draft sets ready when all green, and flags stuck items. Details: engine CONTRACTS.md §10–§14.
**Why.** Keeps each run small and independent; state changes in one place; no webhooks or servers.
**Trade-offs.** Up to 10 minutes of lag on transitions (Refresh button helps). Cross-repo slices need a `repo:` tag in the spec.

## ADR-032 — Factory reviews never approve

**Context.** A second model reviews every factory PR.
**Decision.** The review bundle posts COMMENT reviews only. Approval and merge stay with humans (or with branch-protection rules the client sets).
**Why.** Keeps the human gate honest and avoids one bot approving another's work.
**Trade-offs.** Humans still click approve even on trivial changes.

## ADR-033 — Phase 4 security loop shape

**Context.** The security loop needs scanners, deduplicated work items and proof of fixes. A self-hosted runner can't be set up from the build machine and many clients won't want one at first.
**Decision.** Scanners install per run with pinned versions on whatever runner `runners.verify` names (default `ubuntu-latest`). Findings are normalised and fingerprinted into `factory-data/findings/index.json`; high/critical become `type:vuln` items; a rescan that no longer reports a fingerprint closes it. `sec-fix` proves a fix by re-running the scanner. No model triage in Phase 4. Details: CONTRACTS.md §16–§20.
**Why.** Works on any client without new infrastructure; every claim of "fixed" is the scanner's, not the model's.
**Trade-offs.** Slower runs (tool installs); no reachability analysis yet; private registries need a self-hosted runner.

## ADR-034 — Sensors poll, they don't listen

**Context.** SELF-RUNNING.md wants alerts and failed runs to start work by themselves. GitHub Actions can't receive the App's webhooks for other repos, and a webhook receiver means a server we said we wouldn't run.
**Decision.** One scheduled workflow (hourly) polls Dependabot and code-scanning alerts and default-branch workflow failures for each app's repos, opt-in per app (`apps[].sensors`). Alerts reuse the vuln-scan index and issue rules; failed runs become one `type:bug` issue per repo and workflow. Intake starts fixes for sensor issues when the app's autonomy allows. Every factory PR carries a `## Proof` section built from the run's checks. Details: CONTRACTS.md §21–§22.
**Why.** Keeps the "one App, no server" shape; an hour of latency is fine for CVEs and broken builds.
**Trade-offs.** Up to an hour before work starts; API calls scale with repos (fine below a few hundred).

## ADR-035 — Pen-test safety shape

**Context.** Phase 5 lets agents attack staging. A mistake hits real systems and real people.
**Decision.** A pen test runs only when `security/pentest-authorization.md` is valid: inside its date window, every target in `pentest.scope`, and merged through a PR approved by the named security team (checked through the API, fails closed). The runner locks outbound traffic with iptables to the authorized hosts and the model endpoint and logs every dropped packet; any drop sends the run to a person. Runs start only by hand (dashboard or dispatch). Findings without a working PoC are dropped. Strix and PentAGI sit behind the same adapter so the pilot can compare them (ADR-013 stays open until then). Details: CONTRACTS.md §23–§27.
**Why.** Authorization and scope are enforced by machines, not prompts; proof-only findings keep noise down.
**Trade-offs.** iptables needs sudo (fine on hosted and most self-hosted runners); DNS-based hosts that change IPs mid-run can be blocked; no scheduled pen tests by default.

## ADR-036 — Phase 6 shape: environments as gates, runbooks only

**Context.** Phase 6 adds release, production operations and reporting. These touch production and need clear human gates and audit.
**Decision.** Release approval (gate 3) is a GitHub environment with required reviewers set by the client; the factory only tags or dispatches the client's own deploy. Production actions are limited to named runbooks in `factory.yml`, each dispatching a client workflow with fixed inputs behind an environment approval. Weekly metrics are computed from GitHub and `factory-data` only. Jira comes in through `repository_dispatch`. Argo CD, Grafana, PagerDuty and Sentry sync and drills wait for a pilot that needs them. Details: CONTRACTS.md §28–§33.
**Why.** Reuses GitHub's own approval and audit features; the factory never holds production credentials.
**Trade-offs.** Clients must configure environments and runbooks; no canary or incident views until the ops integrations exist.

## ADR-037 — Phase 7 packaging and controls

**Context.** Someone else must install and upgrade the factory, and a client must be able to stop it instantly.
**Decision.** One deterministic `package.py` turns this dev repo into `factory-engine` and `factory-template` (ADR-028 rewrites); a tag-driven `release-engine` workflow publishes tarballs, checksums and build attestations; clients pull updates with `sync-engine` PRs after checksum checks. A `FACTORY_STOP` variable halts every engine workflow before tokens are minted. `factory-setup` and the dashboard change configuration only through PRs. Details: CONTRACTS.md §34–§38.
**Why.** Upgrades stay reviewable; stopping needs no code change; nothing edits main behind people's backs.
**Trade-offs.** Clients mirror the engine (more repos); the autonomy ladder's merge bundle and track record wait for pilot data.

## ADR-038 — Extra App permissions, kept narrow

**Context.** Several features fell back to optional personal tokens because the App lacked permissions (ISSUES #25, #43). The owner wants permissions as narrow as possible.
**Decision.** Add `security_events: read` and `vulnerability_alerts: read` (alerts sensor, scan import), `variables: write` (Stop/Resume), `pages: write` (setup enables Pages) and `workflows: write` (engine update PRs). Do **not** add `administration`: setup keeps the optional `FACTORY_SETUP_TOKEN` only for the specs ruleset, or reports it as a manual step. Each permission is tied to a lane in `permissions.md`, and the permission-change SOP applies (major version, release notes).
**Why.** Removes most personal-token fallbacks without granting repo administration.
**Trade-offs.** Rulesets still need a person or an optional token; `workflows: write` is powerful — only the sync-engine job's token requests it.

## ADR-039 — Engine copy access, dashboard domain, pen-test default

**Decision.** (1) Workflows read a private engine copy with a `contents: read` App token scoped to that one repo (the App is installed on it). (2) A custom domain for the dashboard is recommended in setup and docs, not required; github.io keeps working. (3) PentAGI is the default pen-test engine (`pentest.engine` default); Strix stays available. PentAGI runs without the Docker socket, so the egress lock is a real control by default.
**Trade-offs.** PentAGI needs a wrapper image and is heavier to set up (ISSUES #32).

## ADR-040 — No outside identity

**Status.** Decided (owner, 2026-12-10). Supersedes ADR-006, ADR-038 and ADR-039 part 1; supersedes the token part of ADR-031.

**Context.** Enterprises won't approve a GitHub App they didn't build, and many won't approve one even when they create it from our manifest. A factory that needs an App doesn't get past security review, so it can't be pitched.

**Options.**
1. Keep the client-created private App (ADR-006).
2. Personal tokens or a machine user from us.
3. The workflow's built-in token by default. Workflow-file changes are made by a named person in Claude Code. The client's own identity (service account or their own App) is an optional mode for cross-repo work and unattended merges.

**Decision.** Option 3. `factory.yml` gets `identity.mode: github-token | client-app | client-token` (default `github-token`). An `identity` action replaces `app-token`. The default topology is the factory in the app repo. Jobs needing what the built-in token can't do fail early with a clear message.

**Why.** Nothing is installed from outside the client, so there is nothing for security to approve beyond the workflows they can read. Every write is either a named person or a token that dies with the job.

**Trade-offs.**
- Multi-repo apps, workflow-file writes and auto-pass merges need the optional client identity.
- PRs opened by the built-in token don't trigger other workflows, so the factory runs its own verify and dispatches what it needs.

## ADR-041 — Dashboard holds no tokens

**Status.** Decided (owner, 2026-12-10). Supersedes ADR-019.

**Context.** Without an App there is no "Sign in with" flow. A token in the browser would be worse.

**Decision.** `factory-pages` publishes a snapshot JSON with each deploy, and the dashboard reads only that. Every action is a link that opens GitHub pre-filled: an issue comment with a `/factory` command, an issue form, or the "Run workflow" screen. A `factory-command` workflow accepts only a fixed grammar, from people with write access, and never passes comment text to a model as instructions. The sign-in helper is archived.

**Why.** No secrets or helper to deploy, and GitHub records each action under the person who confirmed it.

**Trade-offs.**
- Each action takes one more click, to confirm on GitHub.
- Data lags until the next snapshot (each factory run republishes; Refresh dispatches `factory-pages`).
- Private data on Pages needs private Pages or the ADR-027 hosting options.

## ADR-042 — Trust-first positioning and delivery

**Status.** Decided (owner, 2026-12-10). Sets the direction for ADR-014 (business model) and ADR-015 (first bundle).

**Decision.**
- Lead with modernization lanes where proof is clear: CI migration (`migrate-ci`, from the owner's migration harness) first, then the CVE loop.
- Receipts become evidence packs mapped to change-management controls (SOC 2 CC8.1, ISO 27001 A.8.32, ITIL change record).
- The weekly report adds business numbers (hours saved, cost per change, CVE exposure window, migrations done).
- Learnings live in the client's repo.
- Delivered as a UST delivery accelerator per engagement, not a product clients buy and install.

**Why.** Speaks to the people who approve and pay (CIO, CISO, compliance), and avoids vendor-software approval entirely.

**Trade-offs.** The feature and bug lanes are kept but not pitched first. Business numbers depend on baselines the client sets.

## ADR-043 — Remove the CI migration lane

**Status.** Decided (owner, 2026-12-10). Supersedes the "CI migration first" part of ADR-042.

**Context.** Moving a pipeline from GitLab CI to GitHub Actions is a one-off project, not a lifecycle lane. It needs workflow-file writes, which conflict with the built-in-token default (ADR-040). The owner already has a separate migration harness for it.

**Decision.** The `migrate-ci` bundle, its converter, workflows, local mode, tests and the "migrations done" report number are removed from the factory.

**Consequences.**
- Smaller scope: the factory covers features, bugs, security, proof, reports and earned autonomy.
- Workflow-file changes remain only for engine upgrades (`sync-engine`).
- Older rows in build/ISSUES.md for the lane are closed, and history files keep their original text.
