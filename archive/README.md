# Archive (reference only)

Code that the factory no longer uses. Nothing here is run by CI, packaged into the engine release or maintained.

## Why

ADR-040 removed the outside identity: the factory runs with the repository's built-in token, and a client App is optional.
ADR-041 removed the last user of tokens in the browser: the dashboard holds no token and calls no API. It reads one file,
`data/snapshot.json`, built by the `factory-pages` workflow, and every action is a link to GitHub (or a `/factory` comment
command handled by `engine-command.yml`). The sign-in flow and the code that served it are therefore not needed.

## What is here

| Path | What it was |
|---|---|
| `github-app/auth-helper/` | The small service (Cloudflare Worker, Lambda) that swapped a GitHub OAuth code for a user token for the dashboard sign-in. |
| `dashboard-signin/auth.js`, `api.js` | The dashboard sign-in, token storage and GitHub API client. |
| `dashboard-signin/callback-page/` | The OAuth callback page (was `factory-dev/dashboard/auth/`). |
| `dashboard-signin/*.test.js.orig`, `api.test.js` | The tests of the above and the old API-based view tests. Renamed so no test runner picks them up. |

Read them if you ever need to bring a browser sign-in back. Doing so needs a new ADR; ADR-041 says the dashboard holds no tokens.
