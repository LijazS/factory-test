# Context: clickable prototype (`lumen-factory-ui/`)

A static, dependency-free HTML prototype of the Lumen Factory dashboard. It shows what the GitHub Pages dashboard must do; it is not production code.

## How it's built

- Plain HTML pages plus `assets/app.css` and `assets/app.js`. No framework, no build step.
- `app.js` injects the shared header, top nav (Home, Assigned to me, Applications, Activity, Settings), per-app tabs, the theme toggle and the **Stop the line** switch. Each page sets `data-page` (and `data-tab` for app pages) on `<body>` so the right nav item is marked.
- Theme is stored in `localStorage` (`fos-theme2`). Data is hard-coded sample data (example app: `payments-api`).
- Tool logos live in `assets/icons/`; credits in `icons-credits.json`. Add a credit entry for any new icon.

## Pages

| Page | Screen |
|---|---|
| `index.html` | Home: waiting-for-you list, lines per app, results |
| `approvals.html` | Assigned to me (gates waiting for this person) |
| `apps.html` | Applications list |
| `onboard.html` | Add application wizard |
| `governance.html` | Activity / audit |
| `integrations.html` | Settings and integrations |
| `app-overview.html` | App: the line (stations and gates) |
| `app-work.html` | App: work items |
| `app-design.html` | App: spec approval (PAY-412) |
| `app-runs.html` | App: a build run (PAY-418) |
| `app-prs.html` | App: pull requests |
| `app-qa.html` | App: QA |
| `app-security.html` | App: security findings |
| `app-approvals.html` | App: approvals |
| `app-policy.html` | App: controls and autonomy policy |
| `app-platform.html` | App: deployments |
| `app-connections.html` | App: connections |

## When you change the UI

1. Keep the shared shell in `app.js`; don't copy header or nav markup into pages.
2. A new page needs a `data-page` value and, if it's a top-level page, an entry in the `nav` array in `app.js`.
3. Update `software-factory/docs/UI-FEATURE-MAP.md` (how the GitHub-native dashboard delivers each feature) and, if a screen changes, `software-factory/docs/DASHBOARD.md`.
4. Preview with the command in `AGENTS.md`.
