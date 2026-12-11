# factory-dev — the build

> **Round 4 (December 2026):** `github-app/` is optional and only for the client's own `client-app` mode (ADR-040); the `identity` action picks each job's token; the dashboard holds no tokens (ADR-041). See [build/PLAN-ROUND4.md](../build/PLAN-ROUND4.md).

All factory code lives here during development (ADR-026). Four parts, each in its own folder with its own README. Read the README of the part you're touching before you change it.

| Folder | What it is | Ships as |
|---|---|---|
| [`engine/`](engine/) | Reusable workflows, composite actions, agent bundles, schemas, runner images. The product's brain and hands. | `factory-engine` repo, semver tags; clients mirror it |
| [`dashboard/`](dashboard/) | The GitHub Pages dashboard: a static single-page app, the factory floor | Built artifact inside each engine release; deployed by the client's `factory-pages` workflow |
| [`github-app/`](github-app/) | Optional `client-app` mode: the manifest and permission list for the client's own private GitHub App (workflow permissions only, no user sign-in) | Inside each engine release; a client who wants an App creates their own from the manifest |
| [`template/`](template/) | Contents of the client factory repo: `factory.yml`, thin caller workflows, issue templates, CODEOWNERS | `factory-template` repo ("Use this template") |

How they fit: a client makes a factory repo from **template** and mirrors **engine**; nothing else is installed (the workflows use the built-in token). A client that wants cross-repo work or unattended merges can create their own private App from **github-app**'s manifest, or use a service-account token. The template's thin workflows call the engine; the engine's `factory-pages` step publishes the **dashboard** with a snapshot, which holds no tokens and sends every action to GitHub.

Design: `software-factory/docs/ARCHITECTURE.md` §3 (repos), §6 (workflows), §7 (identity and the optional App), §8 (bundles), §9 (dashboard).
CI/CD, versioning and release SOPs: `software-factory/docs/RELEASE.md`.
Running the checks: run `bash factory-dev/scripts/check.sh` from the repo root before every commit.

At Phase 7 the folders split out: `engine/`, `dashboard/` and `github-app/` → `factory-engine`; `template/` → `factory-template`.
