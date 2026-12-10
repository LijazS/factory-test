# dashboard/

The GitHub Pages dashboard: the factory floor where people see orders, stations, gates and proof. It holds no tokens (ADR-041): it reads a published snapshot, and every action is a link to GitHub.

## What it must do

- Match the clickable prototype in `lumen-factory-ui/` (see `context/ui-prototype.md`).
- Every feature and how it's delivered: `software-factory/docs/UI-FEATURE-MAP.md`.
- Screens, actions and security: `software-factory/docs/DASHBOARD.md` (the old-to-new action mapping is in its section 6); ADR-018, ADR-040 and ADR-041.

## How it works

- Static single-page app; no backend of our own (ADR-001, ADR-018). Plain HTML, CSS and ES modules, no npm packages and no build step (ADR-029).
- Reads **only same-origin files**: `config.json`, `labels.json` and `data/snapshot.json`. No sign-in, no token, no call to `api.github.com`. The content security policy is `connect-src 'self'`, and a test fails if `src/` contains an API address, a bearer header or `sessionStorage`. Only the theme choice is kept in `localStorage`.
- `data/snapshot.json` is built by `factory-dev/engine/actions/snapshot/build_snapshot.py` inside `engine-pages.yml`, with the built-in token (read-only) and the `factory-data` branch. Contract: CONTRACTS.md section 42; schema `factory-dev/engine/schemas/snapshot.schema.json`. It never holds secrets, tokens, raw comment bodies or agent logs.
- `factory-pages.yml` publishes every 15 minutes, on `workflow_dispatch`, and after a `factory-reconcile` run. The page shows "Data as of <time>" and a warning when the snapshot is older than twice the schedule (`snapshot_minutes` in `config.json`). It reloads the file every 60 s.
- **Actions are handoffs** (`src/handoff.js`, one tested module). Each one is a link that opens in a new tab with `rel="noopener noreferrer"`:
  - a GitHub page (issue, pull request, files tab, run page, edit page, variables page);
  - a **command**: GitHub cannot prefill a comment, so the dashboard copies `/factory spec 12` and shows "Copied: /factory spec 12 — paste it as a comment";
  - a **prefilled issue form** for new orders (`issues/new?template=feature.yml&title=...`);
  - a **Run workflow** page (`actions/workflows/<file>`) with the values to type listed on the page.
  Commands are read by `engine-command.yml` (CONTRACTS.md section 43). The old-to-new list is in DASHBOARD.md section 6.1.
- Header: **Refresh** opens the Run workflow page of `factory-pages.yml`; **Reload** re-reads the snapshot; **Stop the line** opens the repository variables page (or use `/factory stop` with a client App); a red banner with a resume link shows while `FACTORY_STOP` is set.
- Screens (hash routes): `#/` board with the weekly report tiles, `#/item/<n>` work item, `#/item/<n>/spec` spec links, `#/new` new request, `#/runs`, `#/activity` (filter and "Export JSON lines" from the snapshot, no network), `#/security[?app=]`, `#/qa`, `#/pentest`, `#/deployments[?app=]`, `#/setup`, `#/settings`, `#/engine`.
- Dropped with the API: the in-page spec editor, the issue and status-comment text, and the Proof panel text (the page links to GitHub for those). Pull requests in other repositories show "not readable" unless the client uses a client App (ADR-040).
- **Domain (ADR-039).** A custom domain is still recommended: on `<org>.github.io` every Pages site of the org shares the dashboard's origin. With no token in the page the risk is smaller, but the snapshot is readable by any script on that origin.
- Untrusted text (titles, findings) is rendered as text nodes; markdown goes through `src/markdown.js`, which escapes all HTML first and links only http(s).

### Run it locally

Build a snapshot (needs a token with read access and `pyyaml`) and serve the folder:

```
mkdir -p /tmp/dash/data
cp -r factory-dev/dashboard/* /tmp/dash/ && cp factory-dev/dashboard/config.json.example /tmp/dash/config.json
GITHUB_TOKEN=... GITHUB_REPOSITORY=ORG/FACTORY_REPO python3 factory-dev/engine/actions/snapshot/build_snapshot.py --out /tmp/dash/data/snapshot.json
python -m http.server --directory /tmp/dash 8766
```

Open `http://localhost:8766/`. Tests: `node --test "factory-dev/dashboard/tests/*.test.js"` (also run by `bash factory-dev/scripts/check.sh` and the `ci-dashboard` workflow).

### Files

| Path | What |
|---|---|
| `index.html` | The single page: header, `<main>`, content security policy |
| `config.json.example` | `{owner, repo, title, snapshot_minutes, holdout_repo?, engine_upstream?}`; `engine-pages` writes the real `config.json` at deploy time |
| `labels.json` | Copy of `engine/labels.json` (stage order for the board); a test fails if they drift |
| `assets/app.css` | Copied from the prototype (`lumen-factory-ui/assets/app.css`) |
| `assets/dashboard.css` | Small additions: timeline, markdown, dialog, stale note |
| `src/app.js` | Loads config, labels and snapshot; routing; "Data as of" and stale warning; 60 s reload; theme toggle |
| `src/snapshot.js` | Snapshot check, age and stale test, item and pull request lookup |
| `src/handoff.js` | Builds every link, command and prefilled form |
| `src/actions.js` | Renders a handoff as a link, copies the command, shows the note |
| `src/views.js` | Board, work item, spec, new request, runs, activity, security and QA screens |
| `src/pentest.js` | Pen test page: authorization parser, window check, start handoff, runs, findings |
| `src/deployments.js` | Deployments page: ready to release, waiting approvals, past releases, runbooks |
| `src/admin.js`, `src/admin-model.js` | Setup, Settings and Engine pages; stop-the-line banner and button; version compare |
| `src/dom.js` | `h()` element helper, chips, panels |
| `src/model.js` | Pure logic: board grouping, report tiles, routes, request forms, runs, activity, security findings |
| `src/markdown.js` | Safe markdown renderer |
| `src/theme.js` | Sets the saved theme before first paint |
| `tests/*.test.js` | `node:test` unit tests (model, markdown, handoff, snapshot, views with a tiny fake DOM, pen test) |
| `tests/check-site-files.sh` | ADR-027 check: only app file types, no secrets |
| `package.json` | Only `{"type": "module"}`; no dependencies |

The sign-in code (`auth.js`, `api.js`, the callback page) and the sign-in helper are in `archive/` at the repo root.

Deploy: `.github/workflows/engine-pages.yml` (reusable) copies this folder, builds the snapshot, writes `config.json`, runs the file check and publishes to Pages; `factory-pages.yml` is this repo's own caller. The deployed copy leaves out `tests/` and `package.json`.

## Rules

- **No client data in the build** beyond the snapshot, which holds no secrets. CI fails the build if anything but app files is in it (ADR-027).
- The same build must run on Pages or any static host (ADR-027).
- Keep it dependency-light and buildable to plain static files.
- Reuse the prototype's look (`lumen-factory-ui/assets/app.css`) rather than inventing a new one.

## CI and release

CI: unit tests and the file check (`ci-dashboard`). Released inside each engine release; the client's `factory-pages` workflow deploys it. See RELEASE.md.
