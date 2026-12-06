# dashboard/

The GitHub Pages dashboard: the factory floor where people see orders, stations, gates and proof, and act on them.

## What it must do

- Match the clickable prototype in `lumen-factory-ui/` (see `context/ui-prototype.md`).
- Every feature and how it's delivered (Native, Workflow, Runner, Helper): `software-factory/docs/UI-FEATURE-MAP.md`.
- Screens, roles, sign-in and security: `software-factory/docs/DASHBOARD.md`; ADR-018 and ADR-019.

## How it works

- Static single-page app; no backend of our own (ADR-001, ADR-018).
- Reads issues, PRs, workflow runs and the `factory-data` branch with the signed-in person's GitHub token.
- Writes only by starting factory workflows or opening config PRs, so every action goes through GitHub permissions and is logged.
- Signs in with the factory's own GitHub App through the sign-in helper in `github-app/`.

## Rules

- **No client data in the build.** Only app files and public `config.json` values; everything else loads after sign-in. CI fails the build if anything else is in it (ADR-027).
- The same build must run on Pages or any static host (ADR-027).
- Keep it dependency-light and buildable to plain static files.
- Reuse the prototype's look (`lumen-factory-ui/assets/app.css`) rather than inventing a new one.

## CI and release

CI: lint, unit tests, build, a link and accessibility check on the built pages. Built once per engine release and attached to it; the client's `factory-pages` workflow deploys that build. See RELEASE.md.
