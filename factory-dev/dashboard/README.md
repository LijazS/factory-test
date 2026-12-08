# dashboard/

The GitHub Pages dashboard: the factory floor where people see orders, stations, gates and proof, and act on them.

## What it must do

- Match the clickable prototype in `lumen-factory-ui/` (see `context/ui-prototype.md`).
- Every feature and how it's delivered (Native, Workflow, Runner, Helper): `software-factory/docs/UI-FEATURE-MAP.md`.
- Screens, roles, sign-in and security: `software-factory/docs/DASHBOARD.md`; ADR-018 and ADR-019.

## How it works

- Static single-page app; no backend of our own (ADR-001, ADR-018). Plain HTML, CSS and ES modules, no npm packages and no build step (ADR-029).
- Reads issues, PRs and spec files with the signed-in person's GitHub token, straight from `api.github.com`. The token lives in `sessionStorage` only and is never sent anywhere else.
- v0 was read-only: sign-in by token paste, board, work item page, spec viewer, PR status. v1 (CONTRACTS.md section 15) adds the gates: writes go straight to the REST API with the signed-in person's token. "Sign in with the factory App" arrived in v4 (below).
- Screens (hash routes): `#/` board by stage, `#/item/<n>` work item, `#/item/<n>/spec` spec viewer and editor, `#/new` new request, `#/runs` factory workflow runs, `#/activity` activity log, `#/deployments` releases and ops. Reloads every 60 s while the tab is visible, except while a dialog, an open editor, a form field or the new-request page is in use.
- **v2 part 1 (CONTRACTS.md section 20).** `#/security[?app=]`: findings from `factory-data/findings/index.json` (filters: severity, status, tool, repo; counts of open findings per severity; issue link; package and fixed version; reachability and triage show "—"; SBOM note). Missing index shows an empty state. `#/qa`: for each open PR linked from the 30 most recently updated open work items, the latest `factory/verify` check (conclusion and summary title, "not run" if none) and a link to `holdout_repo` from `config.json` (optional, `owner/name`; `engine-pages` does not write it yet).
- **v2 part 2 (CONTRACTS.md section 27).** `#/pentest`: authorization panel (reads `security/pentest-authorization.md` on the default branch, tiny safe front-matter parser for the documented fields; shows owner, approver, targets, window, techniques, contact and "valid now?" for the window only; the full check runs server-side at start; a missing file explains how to add it), Start (mode full or targeted, engine default/strix/pentagi, confirm dialog lists the targets, dispatches `factory-pentest.yml`), Stop (cancels the in-progress run after a confirm), recent runs with a link to the run page for artifacts, and `type:pentest` findings with severity from a `severity:` label or the title. Code in `src/pentest.js`.
- **v3 (CONTRACTS.md section 33).** `#/deployments[?app=]` (code in `src/deployments.js`): ready-to-release items per app with a Release button (dispatches `factory-release.yml` with `app` and `issues`; the confirm lists the items); pending environment approvals of waiting `factory-release` and `factory-ops` runs (`GET /actions/runs/{id}/pending_deployments`, Approve or Reject via POST with a comment, confirm); past releases from `releases/<app>/` on `factory-data` (newest 5 per app); runbooks from the optional `runbooks: [{name, description}]` in `config.json` (the dashboard cannot read `factory.yml`) with a Run button (dispatches `factory-ops.yml` with `runbook`, a required `reason` and an optional `issue`; confirm). Board (home) shows the newest `reports/<YYYY>-W<ww>.json` as metric tiles (numerator / denominator in the tile's title, a note when not computable). Activity has From and To dates (months are read as needed, up to 12) and "Export JSON lines" (Blob download, no server).
- **v4 (CONTRACTS.md section 38).** New pages `#/setup`, `#/settings`, `#/engine` (code in `src/admin.js`, pure parts in `src/admin-model.js`) and a sign-in button (`src/auth.js`).
  - **Sign in with GitHub.** Shown when `config.json` has both `auth_helper_url` and `client_id`. The button stores a random `state` in `sessionStorage` and sends the person to GitHub; on return (`?code=&state=`, via the `auth/callback/` page that forwards the query) the state is checked, the address bar is cleaned, the code goes only to the helper, and the token it returns is kept in `sessionStorage` like a pasted one. Token paste stays on the same page. Helper: `factory-dev/github-app/auth-helper/`.
  - **CSP.** `index.html` has a static meta policy. `engine-pages` adds the helper's origin to `connect-src` when `auth_helper_url` is set. If you deploy another way, add that origin to `connect-src` yourself or the helper call is blocked.
  - **Domain (ADR-039).** A custom domain is recommended, not required. On `<org>.github.io` every Pages site of the org shares the dashboard's origin (CSP `'self'`, the helper's origin check and `sessionStorage` are per origin), so another site could script against it. Set a custom domain in Settings, Pages, then set the helper's `DASHBOARD_ORIGIN` to it. `factory-setup` reports a `dashboard-domain` warning while the address is `*.github.io`.
  - **Setup.** Latest `factory-setup.yml` run (state, time, link to its page and job summary) and whether it has a `setup-report` artifact. The dashboard does not read the report: artifacts are zip files served through a redirect to another host, which a browser page cannot fetch (cross-origin rules and the page's CSP). The checklist is in the run's job summary.
  - **Settings.** `factory.yml` (or the path in `config_path` of `config.json`, e.g. `factory-dev/dogfood/factory.yml`; `engine-pages` publishes it from its `config_path` input) from the default branch, shown read-only. "Edit via PR": edit the text, confirm, and the dashboard creates `config/<yyyymmdd-hhmm>` (UTC) from the default branch, commits `factory.yml` there and opens a pull request into the default branch. It never writes to the default branch.
  - **Engine.** `VERSION` at the root of the factory repo's default branch against the latest release of `engine_upstream` (`owner/name`, optional in `config.json`; release notes shown as escaped markdown), and the open pull requests whose title or branch mentions `sync-engine`.
  - **Stop the line (section 36).** After each page load the dashboard reads the repository variable `FACTORY_STOP`. Set: a red banner with Resume (deletes the variable). Not set: a "Stop the line" button in the header (creates it). If the person may not read variables (403 or 404) both stay hidden. Both ask first. Needs the Variables permission (repository, read and write): signed in with the factory App it works for repo admins now that the App has `variables: write` (ADR-038; the org owner must approve the new permissions once); with a pasted token the token needs it.
- **Writes (v1).** Every write opens an in-page confirm dialog (`<dialog>`, never `window.confirm`) and sends nothing until confirmed; a failure shows GitHub's message in the dialog. Buttons are not hidden for lack of permission: a 403 or 404 shows the error instead.
  - New request: feature or bug form (fields from the template issue forms, a test keeps them in step) creates an issue with the `type:` and `stage:intake` labels.
  - Work item: Generate or Regenerate spec (comment `/factory spec`; not offered for bug, vuln and pentest items); on an open issue also Comment on issue, Close issue (PATCH state closed) and, when it has `stage:needs-human`, the factory's message and "Ask the factory to retry" (`/factory spec` in the spec stages, `/factory build` while building, nothing for fix stages: the engine has no comment for them); the spec page shows the latest comments on the spec PR (read-only); on the spec PR: Approve (review), Merge (the dialog shows check and draft state, starts on Cancel, and asks for a typed "merge" when checks fail), Comment; on each app PR (any repo): Approve, Merge, Revise (comment `/factory revise <text>` on that PR).
  - Spec page: edit `spec.md` in a textarea and save it as a commit on the spec PR's branch (contents API with the current blob sha).
  - Header Refresh: runs `factory-reconcile.yml` on the default branch. Reload re-reads the page.
  - Runs tab: latest `factory-*.yml` runs. Activity tab: `activity/YYYY-MM.jsonl` (this month and last) from the `factory-data` branch; no branch yet shows an empty state.
- PR refs in the status meta are bare numbers (factory repo) or `owner/repo#n`, so app PRs can live in other repos.
- Reads the factory's status comment (`<!-- factory:meta {...} -->`, bot authors only) for linked PRs: `spec_pr`, `spec_dir`, and `code_prs` (list of numbers, `owner/repo#n` strings or `{repo, number}`; the engine does not write code PRs yet).
- **Proof (CONTRACTS.md section 22).** The work item page shows the `<!-- factory:proof -->` block of each code PR body as a Proof panel (markdown, same safe renderer; the hidden line keys are dropped). Board cards in `code-review` and `ready-to-release` show a `proof n/m` chip from the status meta `proof` (their status comments are read, at most 30 per load).
- Untrusted text (issues, comments, specs) goes through `src/markdown.js`, which escapes all HTML first and links only http(s).

### Run it locally

```
python -m http.server --directory factory-dev/dashboard 8766
```

Open `http://localhost:8766/?owner=ORG&repo=FACTORY_REPO` and paste a fine-grained token with read access to that repo (Contents, Issues, Pull requests, Checks, Actions) and to the app repos. To use the buttons it also needs write on Issues, Pull requests and Contents (Actions: write for Refresh). Or copy `config.json.example` to `config.json` (git-ignored) and drop the query string.

Tests: `node --test "factory-dev/dashboard/tests/*.test.js"` (also run by `bash factory-dev/scripts/check.sh` and the `ci-dashboard` workflow).

### Files

| Path | What |
|---|---|
| `index.html` | The single page: header, `<main>`, content security policy |
| `config.json.example` | `{owner, repo, title, holdout_repo?, runbooks?, auth_helper_url?, client_id?, engine_upstream?, config_path?}`; `engine-pages` writes the real `config.json` at deploy time |
| `labels.json` | Copy of `engine/labels.json` (stage order for the board); a test fails if they drift |
| `assets/app.css` | Copied from the prototype (`lumen-factory-ui/assets/app.css`) |
| `assets/dashboard.css` | Small additions: timeline, markdown, sign-in, dialog |
| `src/app.js` | Config, sign-in, routing, 60 s refresh, theme toggle |
| `src/views.js` | Board, work item, spec, new request, runs, activity, security and QA screens |
| `src/pentest.js` | Pen test page: authorization parser, window check, start and stop, runs, findings |
| `src/deployments.js` | Deployments page: release, pending approvals, past releases, runbooks |
| `src/admin.js` | Setup, Settings and Engine pages; stop-the-line banner and button |
| `src/admin-model.js` | Pure parts for those pages: branch name, config edit check and PR flow, version compare, sync PR filter, stop-the-line state |
| `src/auth.js` | Sign in with GitHub: config check, state, authorize URL, return check, code exchange with the helper |
| `auth/callback/` | The App's callback page: forwards `code` and `state` to the main page |
| `src/actions.js` | Confirm dialog and the write buttons (spec, approve, merge, revise, refresh) |
| `src/dom.js` | `h()` element helper, chips, panels |
| `src/api.js` | GitHub REST wrapper: auth headers, Link pagination, ETag cache, clear errors; write calls (issue, comment, review, merge, file update, workflow dispatch), runs and file reads |
| `src/model.js` | Pure logic: label parsing, status meta, board grouping, PR summary, routes, request forms, runs, activity, security findings, verify check |
| `src/markdown.js` | Safe markdown renderer |
| `src/theme.js` | Sets the saved theme before first paint |
| `tests/*.test.js` | `node:test` unit tests (model, markdown, api, and views with a tiny fake DOM) |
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
