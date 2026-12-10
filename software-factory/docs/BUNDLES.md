# Bundles

A **bundle** is a versioned, self-contained team of agents for one job. Each factory stage runs one or more bundles through the common bundle runner (see [ARCHITECTURE.md §8](ARCHITECTURE.md#8-bundle-runtime)).

Bundles let us improve, swap or sell capabilities independently: a client can pin `dev@1.3`, try `pentest@2.0-beta`, or replace our `vuln-scan` with their own.

---

## 1. Bundle format

```
bundles/<name>/
├── bundle.yml            # manifest (required)
├── README.md             # what it does, inputs, outputs, limits
├── prompt.md             # the top-level task prompt template
├── agents/               # Claude Code subagents (*.md with frontmatter)
├── skills/               # skills (<skill>/SKILL.md + references)
├── mcp.json              # MCP servers the bundle needs (optional)
├── checks/               # deterministic checks run after the agent (scripts)
├── policies/             # bundle-specific policy rules (e.g. slop rules)
├── container/            # Dockerfile if the bundle needs its own image (optional)
└── tests/                # golden inputs + expected outputs for bundle CI
```

### 1.1 `bundle.yml` manifest

Full example: [examples/bundle.yml](../examples/bundle.yml).

```yaml
name: dev
version: 1.3.0
stage: build                     # intake | spec | build | fix | verify | release | report
description: Implements an approved spec as vertical slices with tests.

runtime:
  agent: claude-code             # runtime adapter
  model_role: worker             # planner | worker (mapped to factory.yml models roles)
  max_turns: 80                  # lowered by tier: tier:1 25, tier:2 60 (factory.yml models.max_turns {"1": n, "2": n} replaces them)
  timeout_minutes: 45

inputs:
  required: [work_item, spec_path, target_repos]
  optional: [previous_review_comments]

outputs:
  produces: [changes, checks]    # fields of result.json this bundle fills

permissions:                     # what the runner may publish on the bundle's behalf
  repos: target                  # none | factory | target
  can_edit:
    deny_paths: [".github/workflows/**", "**/*.pem", "**/.env*"]
  max_files_changed: 40
  max_lines_changed: 800

tools:
  mcp: [github-readonly]         # names from mcp.json
  shell: allowlist               # none | allowlist (read-only + factory.yml build/test/lint) | open (any Bash; dev, bugfix, sec-fix)
  network: model-only            # model-only | staging | internet

checks:                          # deterministic gates after the agent finishes
  - build
  - tests
  - lint
  - slop-guard

runner:
  labels_from: runners.default   # which runners entry in factory.yml
```

### 1.2 Resolution order

When `factory.yml` says `bundles.build: { use: core/dev@1 }`:

1. `bundles/dev/` in the **client factory repo** (client override), if present and versions match.
2. `bundles/dev/` in the **engine mirror** at the configured engine ref.

`core/` = shipped with the engine. `local/` = defined in the client factory repo.

### 1.3 Bundle rules (all bundles)

- A bundle **never** gets a write token. It edits a workspace and writes `out/result.json`; the runner publishes.
- A bundle **must** fill `status` and `summary` in `result.json`; `needs_human` is a valid, honest outcome.
- A bundle **must** respect `permissions` — the runner rejects results that violate them.
- A bundle **must** ship `tests/` golden cases; engine CI runs them on every bundle change.

---

## 2. Bundle catalogue

| # | Bundle | Stage | Model role | Runner | Verifiable output |
|---|---|---|---|---|---|
| 1 | `intake` | intake | worker | hosted | Classified, deduped work item |
| 2 | `spec` | spec | planner | hosted | Spec PR + `slices.json` |
| 3 | `dev` | build | worker (+ planner for tier 2) | hosted / self-hosted | PRs with passing build + tests |
| 4 | `slop-guard` | build, fix | none / worker | hosted | Pass/fail report on every PR |
| 5 | `bugfix` | fix | worker | hosted / self-hosted | Failing repro test → passing |
| 6 | `vuln-scan` | verify | worker (triage only) | `factory-verify` | Normalised findings (SARIF → work items) |
| 7 | `pentest` | verify | planner | `factory-pentest` | Findings with working PoC |
| 8 | `sec-fix` | fix | worker | hosted / self-hosted | PoC test fails after patch |
| 9 | `release` | release | worker | hosted | Release notes + deploy trigger |
| 10 | `report` | report | worker | hosted | Metrics JSON + summary |
| + | `migrate` (optional) | build | worker | hosted | CI migrated, pipeline green (superseded by `migrate-ci`, 2.17) |
| 16 | `migrate-ci` | build | worker | local (a person's checkout) or CI (`engine-migrate.yml`, needs a client identity) | GitLab CI migrated to Actions: workflows, mapping report, open questions |
| 11 | `review` | build, fix | reviewer (other vendor) | hosted | Review comments + pass/block on every factory PR |
| 12 | `merge` | build, fix | none (deterministic) | hosted | Auto-pass decision + merge, recorded in the receipt |
| 13 | `qa` | verify | planner | hosted (no app-repo write) | Draft hidden tests as a PR on the holdout repo |
| 14 | `investigate` | ops | planner (read-only) | `factory-ops` | Incident analysis + suggested runbook actions |
| 15 | `onboard` | onboarding | worker | hosted + `factory-ops` | Readiness report: tests, coverage, flaky, vulnerabilities, secrets, deploy check |

---

### 2.1 `intake`

**Purpose:** turn raw requests into clean, classified work items.

| | |
|---|---|
| Trigger | New issue, Jira dispatch, imported alert, uploaded pen-test report |
| Inputs | Issue body / Jira payload, `factory.yml` apps list, open work items (for dedupe) |
| Does | Parses issue forms; infers app and type when missing; proposes risk tier (0/1/2); detects duplicates; splits multi-finding reports into one item each; rewrites vague requests into a clear problem statement (kept alongside the original text, never replacing it) |
| Outputs | Labels (`type:*`, `app:*`, `tier:*`), status comment with metadata, next stage |
| Tools | GitHub read-only (issues search) |
| Guardrails | Never closes an issue on its own except exact-duplicate fingerprints; ambiguous items → `needs_human` with specific questions |
| Done when | Item has type, app, tier, and either a next stage or a question for a human |

**Risk tiers (default policy, editable in `factory.yml`):**

| Tier | Examples | Process |
|---|---|---|
| 0 — trivial | Dependency patch bump, typo, config value | Skip spec; straight to build/fix; normal PR review |
| 1 — standard | Small feature, normal bug, single-repo change | Short spec (problem, acceptance criteria, test plan) |
| 2 — large | Multi-repo feature, schema/API change, auth/payment code | Full spec: + design, contracts, slices, risks; tech-lead CODEOWNER required |

---

### 2.2 `spec`

**Purpose:** front-load human judgement where it is cheapest — before code exists.

| | |
|---|---|
| Trigger | `intake` dispatch for feature/chore; "Regenerate spec" |
| Inputs | Work item, app config, read-only checkout of target repos (for context), similar past specs |
| Does | Explores the codebase; writes `spec.md`; splits work into vertical slices (each 100–300 lines, end-to-end, testable); lists affected repos; drafts acceptance tests in plain language |
| Outputs | Branch `spec/<id>-<slug>` in factory repo with `specs/<id>-<slug>/spec.md` + `slices.json`; spec PR linked to the work item |
| Tools | Read-only code search MCP, GitHub read-only |
| Guardrails | Must list open questions explicitly instead of guessing; tier 2 specs must include contracts (API/schema) and a rollback note |
| Done when | Spec PR is open and passes the spec lint check (all required sections present) |

**`spec.md` sections:**

1. Problem & users (from the request, in plain words)
2. Acceptance criteria (numbered, testable)
3. Out of scope
4. Affected apps & repos
5. Design (tier 2: components, contracts, data changes, sequence diagram)
6. Slices (summary of `slices.json`)
7. Test plan
8. Risks, open questions, rollback

**`slices.json`:**

```json
[
  { "id": 1, "repo": "acme/shop-orders", "title": "Coupon model + migration", "acceptance": [1], "depends_on": [] },
  { "id": 2, "repo": "acme/shop-orders", "title": "Apply coupon at checkout API", "acceptance": [2, 3], "depends_on": [1] },
  { "id": 3, "repo": "acme/shop-frontend", "title": "Coupon field on checkout page", "acceptance": [4], "depends_on": [2] }
]
```

**Approval (Gate 1):** a human reviews the spec PR. Comments → `/factory spec` regenerates with the comments as input. Merge = approved; the merge event starts `build`.

---

### 2.3 `dev`

**Purpose:** implement an approved spec, slice by slice, with tests.

| | |
|---|---|
| Trigger | Spec PR merged; `/factory build`; review comments on a factory PR (`/factory revise`) |
| Inputs | Approved spec + slices, target repos checkout, repo build/test/lint commands |
| Does | For each slice in dependency order: write tests from acceptance criteria → implement → run build/test/lint → fix until green or budget hit; one branch per repo; draft PR until all repos are green, then ready-for-review |
| Outputs | One PR per affected repo, each linking the work item and spec, with a "What changed / How it was tested / Slices covered" description |
| Tools | Shell (`shell: open`, any command; network locked to the model, GitHub and the stack's registries, more via `network.allow_extra`), code search MCP, GitHub read-only |
| Guardrails | Deny edits to CI files, secrets, lockfiles outside dependency updates; max diff per policy; no new dependencies without listing them in the PR description; must not delete or skip existing tests |
| Done when | All slices implemented, all checks green, `slop-guard` passes |

**Revisions:** reviewer comments on an app PR + `/factory revise` → `dev` re-runs with the comments as input on the same branch.

---

### 2.4 `slop-guard`

**Purpose:** catch the shortcuts AI-written code takes to pass tests. Runs on every factory PR, and can be offered as a standalone product.

| | |
|---|---|
| Trigger | After `dev`, `bugfix`, `sec-fix`; also as a required check on factory PRs |
| Inputs | PR diff, repo language config |
| Does | Deterministic rules first (fast, no model); optional model review for judgement calls |
| Outputs | Check result + inline annotations; slop score per 1,000 lines for metrics |
| Guardrails | Deterministic failures block; model-only opinions are warnings |

**Default rules:**

| Rule | Example |
|---|---|
| Swallowed exceptions | Empty `catch`, `except: pass`, catch-all that only logs |
| Loosened types | New `any`, `as unknown as`, `# type: ignore`, `@SuppressWarnings` |
| Test tampering | Deleted tests, `.skip`, `@Disabled`, weakened assertions, snapshot rewrites without spec mention |
| Hard-coded secrets | Keys, tokens, passwords |
| Oversized change | Above policy limits |
| Dead code / TODOs | New `TODO`/`FIXME` without linked work item |
| Suspicious dependency | New package not in spec; typo-squat check |
| Copy-paste duplication | Large duplicated blocks |

---

### 2.5 `bugfix`

**Purpose:** fix bugs with proof. Reproduce first, fix second.

| | |
|---|---|
| Trigger | `type:bug` work item after intake |
| Inputs | Bug report, logs/stack traces attached, target repos |
| Does | 1) write a failing test that reproduces the bug; 2) if it cannot reproduce within budget → `needs_human` with what it tried; 3) fix; 4) prove the test now passes and nothing else broke |
| Outputs | PR containing the repro test + fix; PR description shows the test failing before and passing after |
| Guardrails | A fix without a repro test is not allowed (except tier-0 with human override label `no-repro-ok`) |
| Done when | Repro test fails on base branch, passes on fix branch; all other checks green |

---

### 2.6 `vuln-scan`

**Purpose:** find known vulnerability classes continuously and turn them into deduplicated work items.

| | |
|---|---|
| Trigger | After staging deploy (changed repos), nightly (all repos), on demand |
| Inputs | Repo checkouts, container images, IaC, existing Dependabot/CodeQL alerts |
| Does | Runs scanners, merges results into SARIF, deduplicates by fingerprint, uses the model **only** to triage (likely false positive? reachable? suggested severity) |
| Outputs | New/updated `type:vuln` work items; `factory-data/findings/index.json` |
| Runner | `factory-verify` (self-hosted, can reach registries) |
| Guardrails | Never downgrades a scanner's critical/high severity automatically — only proposes, human confirms |

**Default scanner set (pluggable):**

| Area | Tools |
|---|---|
| SAST | CodeQL or Semgrep |
| Dependencies (SCA) | OSV-Scanner, plus imported Dependabot alerts |
| Secrets | Gitleaks (plus GitHub secret scanning alerts) |
| IaC | Checkov or Trivy config |
| Containers | Trivy image |

**Fingerprint:** `hash(tool rule id + repo + file path + normalised code location)` — so the same finding is never filed twice and fixed findings auto-close when the scan no longer reports them.

---

### 2.7 `pentest`

**Purpose:** attack staging the way an AI-assisted attacker would, and report only what it can prove.

| | |
|---|---|
| Trigger | After staging deploy of a tier-1/2 change (targeted), weekly (full), on demand |
| Inputs | `pentest.scope` from `factory.yml`, signed `security/pentest-authorization.md`, test accounts (secrets), changed endpoints from the spec (for targeted runs) |
| Does | Recon → hypothesis → exploit attempt → **proof of concept** → report. Uses a pentest engine (PentAGI by default, Strix optional) and/or a Kali MCP toolset, orchestrated by the bundle's planner agent |
| Outputs | `type:pentest` work items, each with reproduction steps, PoC script/request as an artifact, severity, affected repo guess |
| Runner | `factory-pentest` — ephemeral, egress allowlisted to scope + model endpoint only |
| Guardrails | Refuses to start without a valid authorization file and in-scope targets; no DoS, no data destruction, no persistence; privilege escalation stops at proof; every command logged; findings without a working PoC are dropped (or filed as `unconfirmed` low priority if configured) |
| Done when | Run report attached, findings filed, environment destroyed |

**Engine choice (pluggable):**

| Option | Strength | Notes |
|---|---|---|
| PentAGI | Broader, self-hosted, MIT | Default (ADR-039). Runs without the Docker socket, so the egress lock is a real control. Heavier setup: needs a wrapper image (ISSUES #32); did better than Strix in one independent single-run benchmark on an authenticated API |
| Strix | Web apps/APIs, PoC per finding, Apache-2.0 | Optional (`pentest.engine: strix`). Needs the Docker socket, so the egress lock is best effort; results vary with setup and model |
| Kali MCP + bundle agents | Full control of tools and rules | Most work; best for custom scopes |

`security/pentest-authorization.md` must contain: owner, approved targets, date window, allowed techniques, emergency contact. It is merged via PR with a required review from the security team — the merge is the authorization record.

---

### 2.8 `sec-fix`

**Purpose:** fix a vulnerability with proof that it is closed.

| | |
|---|---|
| Trigger | `type:vuln` or `type:pentest` work item |
| Inputs | Finding, PoC artifact (pentest) or scanner evidence, target repo |
| Does | Turns the PoC into an automated regression test (pentest) or uses the scanner rule as the check (vuln); patches; upgrades dependency if SCA |
| Outputs | Fix PR with regression test; after merge + deploy, `verify` re-runs the PoC against staging |
| Guardrails | Same as `dev`; dependency upgrades must pass full test suite; major-version upgrades → tier 2 → spec required |
| Done when | Test/scan fails before, passes after; post-deploy PoC re-run fails to exploit |

---

### 2.9 `release`

**Purpose:** ship approved, verified changes to production.

| | |
|---|---|
| Trigger | "Release" button / `/factory release` once item is `ready_to_release` (or a batch of items) |
| Inputs | Items to release, their merged PRs, app release config |
| Does | Writes release notes from specs + PRs; waits for environment `production` approval (Gate 3); then triggers the app's own deploy (create tag/release in app repos, or dispatch the app's deploy workflow) |
| Outputs | Release notes, tags/releases in app repos, `stage:released`, Jira transitions |
| Guardrails | Cannot run unless all included items are `ready_to_release`; the deploy itself is done by the app's pipeline, not the agent |

---

### 2.10 `report`

**Purpose:** prove value and spot quality drift.

| | |
|---|---|
| Trigger | Weekly schedule, on demand |
| Does | Computes metrics (see ARCHITECTURE.md §16), writes `factory-data/metrics/<week>.json`, posts a summary comment / Slack message; flags trends (rising rework, rising slop score) |

---

### 2.11 `migrate` (optional add-on)

Packages the existing GitLab CI / CodePipeline → GitHub Actions migration harness as a bundle: reads source pipeline, maps jobs/runners/secrets, opens a PR with new workflows, iterates until the workflow run is green. Requires the GitHub App's `workflows: write` permission for the target repos only.

---

(`migrate` above is the original idea. The built lane is `migrate-ci`, section 2.17.)

---

### 2.12 `review`

**Purpose:** a second opinion from a **different model vendor** before any person looks. Runs on every factory PR after `slop-guard`. Reads the spec and diff; posts comments; blocks on serious findings. A company rule can require its vendor to differ from the writer's (ARCHITECTURE §19.6). Its verdict is part of the receipt.

### 2.13 `merge`

**Purpose:** the only step that may merge without a person — and it contains **no model**. It re-reads `factory.yml` and the track record, checks the change's kind and code class, the `hold-for-review` label, all required checks and spot-check sampling, then merges with a token narrowed to that one repo and writes the rule it used into the receipt. Anything that does not qualify waits for human review (ARCHITECTURE §19.1–19.2).

### 2.14 `qa`

**Purpose:** grow the hidden-test suites. Drafts tests from specs and API definitions into a PR on the **holdout repo** for the QA team to review. Runs in a job that cannot write to app repos, and its output is never shown to build agents.

### 2.15 `investigate`

**Purpose:** help during incidents. Triggered by a PagerDuty incident (via ops sync). Read-only access to logs, metrics, recent deploys and changes; writes an analysis with evidence and suggests **runbook actions** from config, which people trigger through `factory-ops` with approval. It never acts by itself.

### 2.16 `onboard`

**Purpose:** decide whether a new application is ready for the line. Runs tests and coverage, detects flaky tests, runs scanners, scans for **live secrets** (which block the start), checks that staging deploys and rolls back via Argo CD, and asks `qa` for starter hidden tests. Output: `factory-data/onboarding/<app>.json`, shown in the Add application wizard.

---

### 2.17 `migrate-ci`

**Purpose:** move a GitLab CI pipeline to GitHub Actions and show exactly what was and was not translated. First lane of the trust-first plan (PLAN-ROUND4 T3).

| | |
|---|---|
| Trigger | A person runs `python3 <engine>/runtime/local.py migrate-ci --repo . [--with-agent]` in their own checkout (workflow files change without a client identity, ADR-040). CI mode: `factory-migrate` ("Run workflow" with an issue number, optional `target_repo`, `templates`, `manual_baseline_minutes`) runs `engine-migrate.yml`, which opens a pull request; it needs a client identity that may write workflow files (`client-app` with Workflows permission, or `client-token`) and in `github-token` mode stops before any model and points to local mode |
| Inputs | `.gitlab-ci.yml` plus `include: local:` files; optional golden-template mapping file; optional `bundles.migrate-ci.manual_baseline_minutes` |
| Does | 1) A deterministic converter (`engine/migrate/`, no model) writes the workflow, `migration-report.json` and `MIGRATION.md`; every construct is `mapped`, `approximated` or `unmapped` (an open question). 2) The agent resolves only the open items it can settle from the repo and records a resolution or a clear question for each; it may not rewrite fully mapped jobs |
| Outputs | `.github/workflows/ci.yml`, `MIGRATION.md`, `migration-report.json`, `migration-resolutions.json`; PR body with the mapped/approximated/unmapped counts and a link to `MIGRATION.md`; `manual_baseline_minutes` passed through for receipts |
| Checks | YAML parses, every source job is in the report, no inline secrets, top-level `permissions`, actions pinned or flagged, `actionlint` when installed, fully mapped jobs unchanged, PR body counts |
| Guardrails | Local mode never commits or pushes (a person does); CI mode opens a pull request from a fresh runner after running the converter and every check again (the agent job holds no write token); secret values are never copied (`${{ secrets.NAME }}` placeholder plus a question); denied paths `.gitlab-ci.yml`, `migration-report.json`, `.env`, keys; `.github/workflows` is allowed because workflows are the output |
| Done when | Checks pass and every approximated or unmapped item has a resolution or a question for the person |

Details, the full mapping table and the golden-template format: `factory-dev/engine/bundles/migrate-ci/README.md`.

---

## 3. Writing a new bundle (checklist)

1. Copy `bundles/_template/`.
2. Fill `bundle.yml`: stage, model role, inputs, outputs, permissions, tools, checks.
3. Write `prompt.md` with placeholders (`{{work_item}}`, `{{spec}}`, …) — the runner fills them.
4. Add agents/skills; keep each agent focused on one role.
5. Add deterministic `checks/` — the bundle is only as trustworthy as its checks.
6. Add at least three golden `tests/` cases (one success, one `needs_human`, one policy violation).
7. Run `factory bundle test <name>` locally (engine CLI) and in CI.
8. Version it (semver) and reference it in `factory.yml`.

---

## 4. Bundle versioning & distribution

- Core bundles are versioned with the engine but carry their own semver in `bundle.yml`.
- Breaking changes to inputs/outputs → major version bump; `factory.yml` pins major (`dev@1`).
- Premium bundles (e.g. `pentest`, `migrate`) can be distributed separately to paying clients as release assets imported into the engine mirror.
