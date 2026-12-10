# Lumen Factory — agent instructions

Single source of truth for every coding agent (Claude Code, Codex, Copilot, Cursor, Gemini). `CLAUDE.md` only imports this file, so each tool loads these instructions exactly once. Gemini CLI reads it only if `context.fileName` is set to `AGENTS.md` in its settings.

## Intent

This repo holds **Lumen Factory**: a "lights-on" software factory that runs a product's lifecycle inside the client's own GitHub, with people approving at gates. The engine, bundles, dashboard and template are built in `factory-dev/` (rounds 1–3).

Current direction (round 4, December 2026) — **trust-first**. Read `software-factory/docs/TRUST-FIRST.md`; plan in `build/PLAN-ROUND4.md`.
- **No outside identity (ADR-040).** Nothing installed from outside the client's organisation: no GitHub App of ours, no OAuth app, no server.
  - CI uses the workflow's built-in token by default.
  - Workflow-file changes (CI migrations, engine upgrades) are made by a named person in Claude Code.
  - The client's own identity is optional, for cross-repo work and unattended merges.
  - Default topology: the factory lives in the app repo.
- **Dashboard holds no tokens (ADR-041).** It reads a snapshot published by the factory's workflows; every action hands off to GitHub (pre-filled `/factory` comment, issue form or "Run workflow").
- **Proof for auditors and executives (ADR-042).** Receipts become attested evidence packs mapped to change-management controls; the weekly report shows hours saved, cost per change, CVE exposure window and migrations done.
- **Modernization first.** CI migration (`migrate-ci`, GitLab to GitHub Actions) is the first lane, then the CVE loop; delivered as a UST delivery accelerator per engagement.
- **Still true:**
  - self-running sensors
  - agents never hold write tokens (agent/publish split)
  - receipts and the hash-chained activity log
  - hidden tests, Stop the line, the autonomy ladder, bring-your-own model

Docs that described the GitHub App or dashboard sign-in were rewritten for ADR-040 and ADR-041. Only `software-factory/docs/PLAN.md` still carries a banner, as history (its exit-test items for the sign-in and setup wizard are marked superseded inline). `DASHBOARD.md` and `UI-FEATURE-MAP.md` keep a short note that parts of their screens describe a longer-term design than the snapshot dashboard that is built.

## Rules

- **Don't over-engineer.** Prefer the simplest design that works; no new services, databases or frameworks unless the docs already decided on them.
- **Read before you write.** Load only the context file for the area you are touching (index below), then open the specific doc it points to.
- **Keep docs consistent.** A design change usually touches several docs; the context file for that area lists which ones.
- **Don't invent facts.** Competitor claims and numbers need a source link.
- **Plain, short writing.** Tables for comparisons, numbered lists for steps, no filler.
- **Plain git only.** Don't use the `gh` CLI to write anything; it may only read workflow runs and logs. Claude commits locally; the owner pushes with `git push origin`.
- **Authorship.** Every commit is authored by the owner only (the repo's `git config user.name`/`user.email`). No Claude author, no `Co-Authored-By` trailer, no session links or "Generated with" lines in commits, PRs or files.
- **Big docs: read by section.** `ARCHITECTURE.md`, `DASHBOARD.md`, `UI-FEATURE-MAP.md` and both workbooks are long; list their headings first (`grep -n '^#'`) and open only the section you need.
- **Same words everywhere.** Use the terms in the glossary at the end of `software-factory/README.md`.
- **Check your own work.** Run the lint and test commands below before every commit; if a part has none yet, add them.
- **Models.** Plan phases and make design calls with Opus; do the hands-on building with Sonnet.

## Context index — load on demand

| Area | Load this | When |
|---|---|---|
| Clickable prototype (`lumen-factory-ui/`) | `context/ui-prototype.md` | Changing or reviewing any HTML page, CSS or JS; mapping UI to features |
| Current direction | `software-factory/docs/TRUST-FIRST.md`, `build/PLAN-ROUND4.md` | Anything touching identity, the dashboard, evidence, reports or the migrate-ci lane |
| Factory design (`software-factory/`) | `context/factory-design.md` | Architecture, flows, bundles, dashboard behaviour, plan, setup, examples, diagrams |
| Workbooks (root `*.md`) | `context/workbooks.md` | Product strategy, positioning, autonomy model, open design decisions |
| Building the factory | `build/START-PHASE.md` | Starting or resuming implementation (`/phase` in Claude Code) |
| Engine code | `factory-dev/engine/README.md` | Workflows, actions, bundles, schemas, runner images |
| Dashboard code | `factory-dev/dashboard/README.md` | The GitHub Pages dashboard |
| GitHub App code (being archived, ADR-040) | `factory-dev/github-app/README.md` | Only for the optional `client-app` mode |
| Template code | `factory-dev/template/README.md` | The client factory repo template |
| CI/CD and releases | `software-factory/docs/RELEASE.md` | Pipelines, versioning, release, upgrade, hotfix and permission-change SOPs |

Don't load more than you need; most tasks need one context file.

## Building

- Round 4: build one phase of `build/PLAN-ROUND4.md` (T0–T7) at a time, following `build/START-PHASE.md`. Earlier phases are in `software-factory/docs/PLAN.md`.
- Where you are: `build/PROGRESS.md`. Problems found: `build/ISSUES.md`. Decisions: ADRs in `software-factory/docs/DECISIONS.md`.
- Code goes in `factory-dev/`, four parts with a README each: `engine/`, `dashboard/`, `github-app/`, `template/` (ADR-026; overview in `factory-dev/README.md`).
- CI/CD and releases: `software-factory/docs/RELEASE.md`.
- Run `check.sh` on a copy when the folder is slow (the mounted folder is): `rsync -a --delete --exclude node_modules <repo>/ ~/work/repo/ && cd ~/work/repo && bash factory-dev/scripts/check.sh` (about 30 s).

## Map

```
AGENTS.md / CLAUDE.md               agent instructions (this file; CLAUDE.md imports it)
context/                            per-area context files (index above)
build/                              build tracking: START-PHASE.md, PROGRESS.md, ISSUES.md, PLAN-ROUND4.md
factory-dev/                        build code: engine/, dashboard/, github-app/, template/
.claude/commands/phase.md           /phase command for Claude Code
lumen-factory-ui/                   static HTML prototype of the dashboard
software-factory/                   the factory design: README, docs/, diagrams/, examples/
Lumen Factory product plan.md       product plan and autonomy model
Software factory design workbook.md decision workbook (blanks and options)
```

## Commands

- Preview the prototype: `python -m http.server 8765 --directory lumen-factory-ui`, then open http://localhost:8765 (also in `.claude/launch.json`).
- **All local checks:** `bash factory-dev/scripts/check.sh` (Python and Node unit tests, schema and config validation, YAML parse; actionlint and zizmor when installed). Run before every commit.
- Engine Python tests only: `python3 -m unittest discover -s factory-dev/engine/tests`. Node tests only: `node --test "factory-dev/engine/tests/**/*.test.js"`.
- **Verify an evidence pack offline** (hashes, activity chain, control pointers; exit 0 when it verifies): `python3 factory-dev/engine/actions/evidence/verify_pack.py evidence-<from>-<to>.zip`.
- **Local mode** (a person in their own checkout; never commits or pushes): `python3 factory-dev/engine/runtime/local.py migrate-ci --repo . [--with-agent] [--templates PATH] [--out .github/workflows]` converts `.gitlab-ci.yml` to GitHub Actions and writes `MIGRATION.md` and `migration-report.json`; without `--with-agent` it needs no model and works offline. Tests: `python3 -m unittest discover -s factory-dev/engine/tests -p "test_migrate*.py"`.
- **Package** (trial run, tree may be dirty): `python3 factory-dev/scripts/package.py v1.0.0 <org> /tmp/out --allow-dirty` writes `factory-engine/` and `factory-template/` (ADR-028 rewrites, self-check).
- **Release notes for a tag** (from `CHANGELOG.md`): `python3 factory-dev/scripts/release_notes.py v1.0.0`. Add every notable change under `## [Unreleased]` in `CHANGELOG.md`.
- **Trust ladder and learnings** (T6): pure code and tests, no commands of their own. `node --test factory-dev/engine/tests/ladder.test.js factory-dev/engine/tests/learnings.test.js` and `python3 -m unittest factory-dev/engine/tests/test_learnings.py`; the workflow is `engine-ladder.yml` (CONTRACTS.md sections 40 and 41).
- **Dashboard snapshot and `/factory` commands** (T2, ADR-041): `python3 -m unittest factory-dev/engine/tests/test_snapshot.py factory-dev/engine/tests/test_command_workflow.py`, `node --test factory-dev/engine/tests/command.test.js "factory-dev/dashboard/tests/*.test.js"`. Build a snapshot by hand: `GITHUB_TOKEN=... GITHUB_REPOSITORY=org/factory python3 factory-dev/engine/actions/snapshot/build_snapshot.py --out snapshot.json` (the dashboard README has the local run). Comment grammar: `/factory <spec|build|retry|investigate|qa> <issue>`, `/factory revise`, `/factory stop`, `/factory resume-line` (CONTRACTS.md section 43). Old sign-in code is in `archive/` for reference only.
- CI on GitHub: `ci-engine`, `ci-template`, `release-engine` (on tag), `e2e` (RELEASE.md §2). Add a line here whenever a part gets new commands.
