# Lumen Factory — agent instructions

Single source of truth for every coding agent (Claude Code, Codex, Copilot, Cursor, Gemini). `CLAUDE.md` only imports this file, so each tool loads these instructions exactly once. Gemini CLI reads it only if `context.fileName` is set to `AGENTS.md` in its settings.

## Intent

This repo holds the design and clickable prototype for **Lumen Factory**: a "lights-on" software factory that runs a product's lifecycle (specs, code, tests, security fixes, pen tests, releases) inside the client's own GitHub, with people approving at gates.

Current direction (December 2026):
- **Self-running.** Sensors (security alerts, failed runs, issues, a nightly check) create work orders; people can also place orders from the dashboard. See `software-factory/docs/SELF-RUNNING.md`.
- **Simple shape.** One GitHub App, a factory repo per client, work runs in the client's GitHub Actions with their own model keys, memory in files and issues, a GitHub Pages dashboard as the factory floor.
- **Packaged per organisation.** Each client creates a private GitHub App from our manifest, makes a factory repo from `factory-template`, keeps a private copy of the engine pinned to a version (e.g. `v1.4.0`), adds model keys as secrets and turns on Pages; a small sign-in helper serves the dashboard. One factory repo per org or product line, connected to many app repos. Details: `software-factory/docs/CLIENT-SETUP.md`, `ARCHITECTURE.md` §3 and §7, `DECISIONS.md`.
- **Proof on every change.** Each order ends with evidence a person can check without reading code.

There is no product code yet: this is docs, diagrams, examples and a static HTML prototype.

## Rules

- **Don't over-engineer.** Prefer the simplest design that works; no new services, databases or frameworks unless the docs already decided on them.
- **Read before you write.** Load only the context file for the area you are touching (index below), then open the specific doc it points to.
- **Keep docs consistent.** A design change usually touches several docs; the context file for that area lists which ones.
- **Don't invent facts.** Competitor claims and numbers need a source link.
- **Plain, short writing.** Tables for comparisons, numbered lists for steps, no filler.
- **Plain git only.** Don't use the `gh` CLI.
- **Big docs: read by section.** `ARCHITECTURE.md`, `DASHBOARD.md`, `UI-FEATURE-MAP.md` and both workbooks are long; list their headings first (`grep -n '^#'`) and open only the section you need.
- **Same words everywhere.** Use the terms in the glossary at the end of `software-factory/README.md`.
- **Check your own work.** Run the lint and test commands below before every commit; if a part has none yet, add them.
- **Models.** Plan phases and make design calls with Opus; do the hands-on building with Sonnet.

## Context index — load on demand

| Area | Load this | When |
|---|---|---|
| Clickable prototype (`lumen-factory-ui/`) | `context/ui-prototype.md` | Changing or reviewing any HTML page, CSS or JS; mapping UI to features |
| Factory design (`software-factory/`) | `context/factory-design.md` | Architecture, flows, bundles, dashboard behaviour, plan, setup, examples, diagrams |
| Workbooks (root `*.md`) | `context/workbooks.md` | Product strategy, positioning, autonomy model, open design decisions |
| Building the factory | `build/START-PHASE.md` | Starting or resuming implementation (`/phase` in Claude Code) |
| Engine code | `factory-dev/engine/README.md` | Workflows, actions, bundles, schemas, runner images |
| Dashboard code | `factory-dev/dashboard/README.md` | The GitHub Pages dashboard |
| GitHub App code | `factory-dev/github-app/README.md` | App manifest, permissions, sign-in helper |
| Template code | `factory-dev/template/README.md` | The client factory repo template |
| CI/CD and releases | `software-factory/docs/RELEASE.md` | Pipelines, versioning, release, upgrade, hotfix and permission-change SOPs |

Don't load more than you need; most tasks need one context file.

## Building

- Build one phase of `software-factory/docs/PLAN.md` at a time, following `build/START-PHASE.md`.
- Where you are: `build/PROGRESS.md`. Problems found: `build/ISSUES.md`. Decisions: ADRs in `software-factory/docs/DECISIONS.md`.
- Code goes in `factory-dev/`, four parts with a README each: `engine/`, `dashboard/`, `github-app/`, `template/` (ADR-026; overview in `factory-dev/README.md`).
- CI/CD and releases: `software-factory/docs/RELEASE.md`.

## Map

```
AGENTS.md / CLAUDE.md               agent instructions (this file; CLAUDE.md imports it)
context/                            per-area context files (index above)
build/                              build tracking: START-PHASE.md, PROGRESS.md, ISSUES.md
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
- **Package** (trial run, tree may be dirty): `python3 factory-dev/scripts/package.py v1.0.0 <org> /tmp/out --allow-dirty` writes `factory-engine/` and `factory-template/` (ADR-028 rewrites, self-check).
- **Release notes for a tag** (from `CHANGELOG.md`): `python3 factory-dev/scripts/release_notes.py v1.0.0`. Add every notable change under `## [Unreleased]` in `CHANGELOG.md`.
- CI on GitHub: `ci-engine`, `ci-template`, `release-engine` (on tag), `e2e` (RELEASE.md §2). Add a line here whenever a part gets new commands.
