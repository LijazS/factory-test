# dashboard/

The GitHub Pages dashboard: the factory floor where people see orders, stations, gates and proof, and act on them.

## What it must do

- Match the clickable prototype in `lumen-factory-ui/` (see `context/ui-prototype.md`).
- Every feature and how it's delivered (Native, Workflow, Runner, Helper): `software-factory/docs/UI-FEATURE-MAP.md`.
- Screens, roles, sign-in and security: `software-factory/docs/DASHBOARD.md`; ADR-018 and ADR-019.

## How it works

- Static single-page app; no backend of our own (ADR-001, ADR-018). Plain HTML, CSS and ES modules, no npm packages and no build step (ADR-029).
- Reads issues, PRs and spec files with the signed-in person's GitHub token, straight from `api.github.com`. The token lives in `sessionStorage` only and is never sent anywhere else.
- v0 is read-only (DASHBOARD.md section 12): sign-in by token paste, board, work item page, spec viewer, PR status. Writes (gates, new requests) come in v1. "Sign in with the factory App" comes in v4.
- Screens (hash routes): `#/` board by stage, `#/item/<n>` work item, `#/item/<n>/spec` spec viewer. Refreshes every 60 s while the tab is visible.
- Reads the factory's status comment (`<!-- factory:meta {...} -->`, bot authors only) for linked PRs: `spec_pr`, `spec_dir`, and `code_prs` (list of numbers, `owner/repo#n` strings or `{repo, number}`; the engine does not write code PRs yet).
- Untrusted text (issues, comments, specs) goes through `src/markdown.js`, which escapes all HTML first and links only http(s).

### Run it locally

```
python -m http.server --directory factory-dev/dashboard 8766
```

Open `http://localhost:8766/?owner=ORG&repo=FACTORY_REPO` and paste a fine-grained token with read access to that repo (Contents, Issues, Pull requests, Checks) and to the app repos. Or copy `config.json.example` to `config.json` (git-ignored) and drop the query string.

Tests: `node --test "factory-dev/dashboard/tests/*.test.js"` (also run by `bash factory-dev/scripts/check.sh` and the `ci-dashboard` workflow).

### Files

| Path | What |
|---|---|
| `index.html` | The single page: header, `<main>`, content security policy |
| `config.json.example` | `{owner, repo, title}`; `engine-pages` writes the real `config.json` at deploy time |
| `labels.json` | Copy of `engine/labels.json` (stage order for the board); a test fails if they drift |
| `assets/app.css` | Copied from the prototype (`lumen-factory-ui/assets/app.css`) |
| `assets/dashboard.css` | Small additions: timeline, markdown, sign-in |
| `src/app.js` | Config, sign-in, routing, 60 s refresh, theme toggle |
| `src/views.js` | Board, work item and spec screens |
| `src/dom.js` | `h()` element helper, chips, panels |
| `src/api.js` | GitHub REST wrapper: auth headers, Link pagination, ETag cache, clear errors |
| `src/model.js` | Pure logic: label parsing, status meta, board grouping, PR summary, routes |
| `src/markdown.js` | Safe markdown renderer |
| `src/theme.js` | Sets the saved theme before first paint |
| `tests/*.test.js` | `node:test` unit tests (model, markdown, api) |
| `tests/check-site-files.sh` | ADR-027 check: only app file types, no secrets |
| `package.json` | Only `{"type": "module"}`, so Node treats the `.js` files as ES modules; no dependencies |

Deploy: `.github/workflows/engine-pages.yml` (reusable) copies this folder, writes `config.json`, runs the file check and publishes to Pages; `factory-pages.yml` is this repo's own caller. The deployed copy leaves out `tests/` and `package.json`.

## Rules

- **No client data in the build.** Only app files and public `config.json` values; everything else loads after sign-in. CI fails the build if anything else is in it (ADR-027).
- The same build must run on Pages or any static host (ADR-027).
- Keep it dependency-light and buildable to plain static files.
- Reuse the prototype's look (`lumen-factory-ui/assets/app.css`) rather than inventing a new one.

## CI and release

CI: lint, unit tests, build, a link and accessibility check on the built pages. Built once per engine release and attached to it; the client's `factory-pages` workflow deploys that build. See RELEASE.md.
