# Changelog

Release notes for the engine, dashboard, GitHub App files and template. One version number covers all four (RELEASE.md section 1). The release workflow copies the section of the tag into the GitHub release, so write each entry for a client reading the notes.

Headings: Added, Changed, Fixed, Breaking, Permission changes, Template changes (RELEASE.md section 3). Write `None` under a heading with nothing to say.

## [Unreleased]

- Direction (round 4, docs only so far): trust-first. No GitHub App by default (ADR-040), a dashboard that holds no tokens (ADR-041), evidence packs and business reporting, CI migration as the first lane (ADR-042). See `software-factory/docs/TRUST-FIRST.md` and `build/PLAN-ROUND4.md`. Nothing in the engine has changed yet.
- Agents that can work: `tools.shell: open` (any Bash) for dev, bugfix and sec-fix; their agent jobs run behind the egress lock (model, GitHub, the repo stack's package registries, `network.allow_extra` in factory.yml). Drops are listed in the run summary, never fail the run.
- Scans: findings under `bundles.vuln-scan.exclude_paths` (default test fixtures) or the repo's `.factory/scan-ignore` are dropped, onboard included; gitleaks findings are always `high`. Onboard uses stack, test, build and lint from factory.yml when `CONFIG_JSON` is passed. Spec prompt: `never_edit` paths are out of scope, never a question. Weekly report counts the needs-human and blocked overlays separately from stages.
- Security N1/N2/N5: spec, review, qa and investigate split into an agent job (no write token, no Jira secret) and a publish job that re-checks the uploaded result as untrusted; the runner deletes the workspace `.claude/` and `.mcp.json` before an agent runs and the claude-code adapter ignores project hooks and MCP servers; intake loads its filter and set-status from the staged engine.
- Build path (B7, B8, B10): slices.json entries get an optional `status` (`todo`/`done`); the dev agent sets `done` per slice, a build skips `done` slices, and the publish job rejects any other change to `specs/**/slices.json` and any change to `spec.md` in a build or fix. Dev has a `test_proof` check (new tests fail on the base, pass on the head; `outputs.tests` maps criterion to test names) and the Proof section lists criterion -> tests -> outcome; `repro_check` and `test_proof` share `base_head.py`. Token budget: turn limit by tier (tier:1 25, tier:2 60; `models.max_turns` in factory.yml overrides), explorer subagents on `models.explore` (default haiku), a repo map file (folders to depth 3 plus the repo's AGENTS.md/CLAUDE.md, about 8 KB at most) for the dev and bugfix prompts, shorter prompts, and tokens and turns in `result.metrics` and the receipt.

### Security (review findings 1 to 4)
- Workflows no longer put `FACTORY_APP_PRIVATE_KEY` or `JIRA_*` in job `env`; the key is passed only to the token step, `JIRA_*` only to status steps, and `HAS_APP` says whether the App is set up.
- `bundle-runner` gives the adapter and the checks an allowlisted environment (model credentials for the adapter only, `runtime.env` for extra names); no `GITHUB_TOKEN`, `ACTIONS_*` or secrets.
- Agent workflows copy the engine to `$RUNNER_TEMP/engine` before the agent runs and run the runner, publish, status and receipt code from there. Dogfood `never_edit` now covers `factory-dev/engine/bundles/**` and `factory-dev/scripts/**`.
- `engine-verify.yml` is split into `prepare`, `test` (no token, no secrets) and `report`.
- `id-token: write` removed from `engine-spec.yml` and `engine-review.yml` (re-enable only for Bedrock through OIDC).
- Pen test (`engine-pentest.yml`) is three jobs: `authorize`, `pentest` (the engine; no App key, no write token, everything after the egress lock runs from a staged copy of the engine) and `sync` (fresh runner; `validate.py` re-checks schema, scope, redaction, fingerprints and the egress drop count before any issue or `factory-data` write; drops above 0 end the run as needs-human). All three run in the GitHub environment `pentest` and check out the default branch. Strix still needs the Docker socket, so its egress lock is best effort; PentAGI drops all capabilities.
- `engine-verify.yml` runs the hidden tests in `docker run --network none --read-only` as a non-root user with the app and only `<app>/<repo>` of the holdout tree mounted read-only; the workflow step writes the exit code. New optional `verify.images` (image per stack). Self-hosted runners that are reused between jobs are not supported for verify.
- Template CODEOWNERS now also protects `/.github/CODEOWNERS` and `/.github/workflows/` (template change: replace `OWNER/security`; create the `pentest` environment, restricted to the default branch).
- Build and fix legs are split in two (finding N1): the `agent` job (read-only token, no App key, no Jira token) runs agent-written code and uploads only `leg.json`, `result.json` and `changes.patch`; the `publish` job runs on a fresh runner, validates the artifact, applies the patch to a clean checkout of the parent commit, re-checks `deny_paths`, `never_edit` and the size limits with the engine's own code, and only then opens the pull request. New `announce` (working stage) and `fetch` (read-only checkout of other repos) jobs. New `bundle-runner/export_leg.py` and `verify_leg.py`.

### Added

- Evidence packs (T4): receipts record `versions` (engine, bundle and `bundle.yml` hash, prompt hash, model, adapter) and `controls` (SOC 2 CC8.1; ISO/IEC 27001:2022 A 8.32, A 8.25, A 8.29, A 8.15; ITIL 4 change enablement) decided from what happened by the rules in `engine/schemas/controls.json`. Activity lines are now hash-chained (`prev`, `hash`). The evidence export adds `controls/` and `AUDITOR.md`, and `actions/evidence/verify_pack.py` checks a pack offline. The PR proof block can show a `Controls:` line. Attestation of receipts and packs needs a workflow change (see `build/T4-WORKFLOW-CHANGES.md`).
- Config and base: `factory.yml` schema with validation, `labels.json`, `load-config` and `set-status` actions (Phase 0).
- Intake: classifies issues (type, app, tier, duplicates, missing fields) and starts the spec or fix workflow (Phase 1).
- Specs: `spec` agent bundle with a spec PR, `/factory spec` and `/factory revise` comments, CODEOWNERS review of `specs/**` (Phase 1).
- Bundle runner with `claude-code`, `script` and `fake` adapters, `publish` and `check-permission` actions (Phase 1).
- Build: `dev` and `bugfix` bundles open reviewed PRs with tests first; `slop-guard` checks, budgets and `policies.never_edit` (Phase 2).
- Dashboard v0 to v3: board, work items, spec and PR gates, Security, QA, Pen test, Deployments and report views, on GitHub Pages (Phases 2, 3, 4, 5, 6).
- GitHub App manifest and permission table; per-job App tokens; multi-repo build with one PR per repo and sibling links (Phase 3).
- `reconcile` every 10 minutes (merged, deploying, released, stuck work), `review` bundle (comment-only reviews), activity log and receipts (Phase 3).
- Vulnerability scanning (Semgrep, OSV-Scanner, Gitleaks, Trivy) with a findings index and `sec-fix` bundle that proves each fix by rescan (Phase 4).
- Holdout `verify` check and `qa` bundle (`/factory qa`); self-hosted runner labels per lane (Phase 4).
- Sensors: hourly polling of Dependabot and code-scanning alerts and failed runs, each becoming an order; `## Proof` section on every factory PR (Phase 4b).
- Pen test: `pentest` bundle with `strix`, `pentagi` and `fake` engines, authorization file checks, egress lock, PoC turned into a regression test (Phase 5).
- Release gate 3: release by tag or client deploy workflow, environment approval, runbooks, read-only `investigate` bundle (Phase 6).
- Weekly report with seven success metrics, evidence export (zip plus checksums), Jira intake and status comments (Phase 6).
- Packaging and release: `package.py`, tag-driven `release-engine` workflow with tarballs, `SHA256SUMS` and build attestations, `sync-engine` upgrade PRs, `e2e` skeleton (Phase 7).

### Changed

- Identity (ADR-040, round 4 T1): the workflow's built-in token is the default. The repository variable `FACTORY_IDENTITY` is `github-token` (default), `client-app` (the client's own GitHub App) or `client-token` (a token the client owns, secret `FACTORY_CLIENT_TOKEN`). The new `identity` action (`actions/identity`) replaces every "Pick the token" step in all `engine-*.yml` workflows, exports `FACTORY_BOT_LOGIN`, masks tokens, and stops early with a clear message when a step needs something the built-in token cannot do (`needs`: `cross-repo`, `workflow-files`, `ruleset-bypass`, `dependabot-alerts`, `variables-write`, `pages-write`). App token steps run only in `client-app` mode. Callers pass `FACTORY_CLIENT_TOKEN` too.
- `factory-setup` no longer lists `FACTORY_APP_ID` and `FACTORY_APP_PRIVATE_KEY` as required secrets; they are optional, with `FACTORY_CLIENT_TOKEN`. Sensors and scan keep code-scanning alerts with the built-in token and skip Dependabot alerts with a note in the run summary. `engine-qa.yml` and `engine-verify.yml` now stop with "No client identity" when the holdout repo is another repo and no client identity is set.
- Private engine copies work (ADR-039, closes ISSUES #44): packaged workflows mint a read-only (`contents: read`) App token scoped to the engine repo before fetching it, only when the App is set up, and fall back to the default token for a public engine. Install the App on the engine repo. The key is only ever passed in a `with:` input. Jobs that run agents or untrusted code (`agent`, `pentest`, `test`) never see the key: each workflow with such jobs gets an `engine-fetch` job (`permissions: {}`, skipped when the line is stopped) that fetches the engine and hands it over as the artifact `factory-engine-<run_attempt>`.
- `engine-review.yml` has a new `fetch` job that holds the read-only App token, checks out the pull request and hands it to the `agent` job as the artifact `factory-review-input-<run_attempt>`; the review agent job no longer references the App key or any token (ISSUES #49).
- `factory-setup` warns when the dashboard is served from a `*.github.io` address and recommends a custom domain (recommended, not required; ISSUES #45).
- PentAGI is now the default pen-test engine (ADR-039, closes ADR-013): `pentest.engine` defaults to `pentagi` in `engine-pentest.yml`, the bundle and the schema. Strix stays selectable (`pentest.engine: strix` or the `engine` input). PentAGI needs a wrapper image (ISSUES #32).

### Fixed

- Status comments are only trusted when a bot wrote them, so a pasted marker cannot change stored state (Phase 0).
- App fields in `factory.yml` are now validated; they had been ignored by the schema (Phase 6).
- Security review: intake output is filtered by an allowlist (no `type:vuln`, `type:pentest`, `source:*` or stage overlays from a person's issue); issue-body meta (fingerprint, `jira_key`, sensor data) is trusted only for Bot-opened issues.
- Security review: the pen-test approving team comes from `pentest.approved_by` in `factory.yml`, not from the file being approved; the egress lock allows no DNS (hosts are pinned in `/etc/hosts`), no longer allows `github.com` or `api.github.com`, and the App private key is out of the pen-test job env; `sync-engine` verifies the release's build attestation and refuses an unattested release unless `allow_unattested` is set.

### Breaking

- A pen test now needs `pentest.approved_by` (an `org/slug`) in `factory.yml`. The `approved_by` line in `security/pentest-authorization.md` is optional and must match it.
- `sync-engine` refuses a release without a readable build attestation unless it is run with `allow_unattested: true`.

### Permission changes

- The GitHub App is no longer required (ADR-040). With the default `github-token` mode the workflows use only the `permissions:` of each job; no App, no new permission. The App permissions below apply to `client-app` mode only. `sync-engine.yml`, other repos, holdout repos, runbooks and releases in other repos, and Dependabot alerts need `client-app` or `client-token`.
The release asks for the GitHub App permissions in `github-app/permissions.md`: metadata read; contents, pull requests, issues, checks and actions write. ADR-038 adds five, so this is a permission change: an org owner approves them in the App settings before merging the upgrade, and until then the lane that needs each one stays off (nothing else breaks). No `administration`.

- `security_events: read` and `vulnerability_alerts: read` (lane: sensors, scan): requested only by the alerts token step in `engine-sensors.yml` and `engine-scan.yml` (the alert-import step). Without them alerts are skipped as before.
- `variables: write` (lane: dashboard): the Stop and Resume button now works for admins signed in with the factory App. No engine job requests it.
- `pages: write` (lane: setup): `engine-setup.yml` enables GitHub Pages with the App; `FACTORY_SETUP_TOKEN` is now only for the specs review rule (Administration write), which is otherwise reported as a manual step.
- `workflows: write` (lane: upgrade): the template `sync-engine.yml` mints an App token for the engine mirror with `contents`, `pull_requests` and `workflows` write. `ENGINE_SYNC_TOKEN` stays as the fallback.

### Template changes

- Identity (ADR-040): the README and the `factory.yml` comments explain `FACTORY_IDENTITY`; every caller passes `FACTORY_CLIENT_TOKEN`. `sync-engine.yml` takes its token from the identity action with `needs: cross-repo,workflow-files`: the weekly run skips with a notice in `github-token` mode, and `ENGINE_SYNC_TOKEN` is replaced by `FACTORY_CLIENT_TOKEN` (mode `client-token`).
- `factory.yml` comment and the `factory-pentest` caller name `pentagi` as the default engine; the README explains the private engine copy (install the App on the engine repo) and the dashboard custom domain.
- `sync-engine.yml` creates its mirror token from the App secrets `FACTORY_APP_ID` and `FACTORY_APP_PRIVATE_KEY` when they exist (ADR-038); `ENGINE_SYNC_TOKEN` is the fallback.
- First template: `factory.yml`, thin caller workflows, issue templates, CODEOWNERS (specs, plus `/security/` and `/factory.yml` for the security team), runners guide, pentest authorization file, and the `sync-engine` workflow (input `allow_unattested`).
