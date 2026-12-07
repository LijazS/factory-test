# Changelog

Release notes for the engine, dashboard, GitHub App files and template. One version number covers all four (RELEASE.md section 1). The release workflow copies the section of the tag into the GitHub release, so write each entry for a client reading the notes.

Headings: Added, Changed, Fixed, Breaking, Permission changes, Template changes (RELEASE.md section 3). Write `None` under a heading with nothing to say.

## [Unreleased]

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

### Breaking

None.

### Permission changes

None. The first release asks for the GitHub App permissions in `github-app/permissions.md`: metadata read; contents, pull requests, issues, checks and actions write.

### Template changes

- First template: `factory.yml`, thin caller workflows, issue templates, CODEOWNERS, runners guide, pentest authorization file, and the `sync-engine` workflow.
