# Changelog

Release notes for the engine, dashboard, GitHub App files and template. One version number covers all four (RELEASE.md section 1). The release workflow copies the section of the tag into the GitHub release, so write each entry for a client reading the notes.

Headings: Added, Changed, Fixed, Breaking, Permission changes, Template changes (RELEASE.md section 3). Write `None` under a heading with nothing to say.

## [Unreleased]

### Security (review findings 1 to 4)
- Workflows no longer put `FACTORY_APP_PRIVATE_KEY` or `JIRA_*` in job `env`; the key is passed only to the token step, `JIRA_*` only to status steps, and `HAS_APP` says whether the App is set up.
- `bundle-runner` gives the adapter and the checks an allowlisted environment (model credentials for the adapter only, `runtime.env` for extra names); no `GITHUB_TOKEN`, `ACTIONS_*` or secrets.
- Agent workflows copy the engine to `$RUNNER_TEMP/engine` before the agent runs and run the runner, publish, status and receipt code from there. Dogfood `never_edit` now covers `factory-dev/engine/bundles/**` and `factory-dev/scripts/**`.
- `engine-verify.yml` is split into `prepare`, `test` (no token, no secrets) and `report`.
- `id-token: write` removed from `engine-spec.yml` and `engine-review.yml` (re-enable only for Bedrock through OIDC).

### Added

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

None.

### Fixed

- Status comments are only trusted when a bot wrote them, so a pasted marker cannot change stored state (Phase 0).
- App fields in `factory.yml` are now validated; they had been ignored by the schema (Phase 6).
- Security review: intake output is filtered by an allowlist (no `type:vuln`, `type:pentest`, `source:*` or stage overlays from a person's issue); issue-body meta (fingerprint, `jira_key`, sensor data) is trusted only for Bot-opened issues.
- Security review: the pen-test approving team comes from `pentest.approved_by` in `factory.yml`, not from the file being approved; the egress lock allows no DNS (hosts are pinned in `/etc/hosts`), no longer allows `github.com` or `api.github.com`, and the App private key is out of the pen-test job env; `sync-engine` verifies the release's build attestation and refuses an unattested release unless `allow_unattested` is set.

### Breaking

- A pen test now needs `pentest.approved_by` (an `org/slug`) in `factory.yml`. The `approved_by` line in `security/pentest-authorization.md` is optional and must match it.
- `sync-engine` refuses a release without a readable build attestation unless it is run with `allow_unattested: true`.

### Permission changes

None. The first release asks for the GitHub App permissions in `github-app/permissions.md`: metadata read; contents, pull requests, issues, checks and actions write.

### Template changes

- First template: `factory.yml`, thin caller workflows, issue templates, CODEOWNERS (specs, plus `/security/` and `/factory.yml` for the security team), runners guide, pentest authorization file, and the `sync-engine` workflow (input `allow_unattested`).
