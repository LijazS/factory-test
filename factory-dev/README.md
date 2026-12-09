# factory-dev — the build

> **Round 4 (December 2026):** `github-app/` becomes optional (ADR-040); an `identity` action replaces `app-token` in phase T1. See [build/PLAN-ROUND4.md](../build/PLAN-ROUND4.md).

All factory code lives here during development (ADR-026). Four parts, each in its own folder with its own README. Read the README of the part you're touching before you change it.

| Folder | What it is | Ships as |
|---|---|---|
| [`engine/`](engine/) | Reusable workflows, composite actions, agent bundles, schemas, runner images. The product's brain and hands. | `factory-engine` repo, semver tags; clients mirror it |
| [`dashboard/`](dashboard/) | The GitHub Pages dashboard: a static single-page app, the factory floor | Built artifact inside each engine release; deployed by the client's `factory-pages` workflow |
| [`github-app/`](github-app/) | GitHub App manifest, permission set, and the dashboard sign-in helper | Inside each engine release; the client creates their own private App from the manifest |
| [`template/`](template/) | Contents of the client factory repo: `factory.yml`, thin caller workflows, issue templates, CODEOWNERS | `factory-template` repo ("Use this template") |

How they fit: a client makes a factory repo from **template**, creates a private App from **github-app**'s manifest, and mirrors **engine**. The template's thin workflows call the engine; the engine's `factory-pages` step publishes the **dashboard**, which signs people in through the App and the sign-in helper.

Design: `software-factory/docs/ARCHITECTURE.md` §3 (repos), §6 (workflows), §7 (App), §8 (bundles), §9 (dashboard).
CI/CD, versioning and release SOPs: `software-factory/docs/RELEASE.md`.

At Phase 7 the folders split out: `engine/`, `dashboard/` and `github-app/` → `factory-engine`; `template/` → `factory-template`.
