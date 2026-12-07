# auth-helper/

The dashboard's "Sign in with GitHub" helper (CONTRACTS.md section 38, ADR-019). It swaps the one-time code GitHub gives the dashboard for a user token, because that swap needs the App's client secret and GitHub's token endpoint does not accept calls from web pages.

```
core.mjs     all the logic: config check, origin check, request building, response shaping, error mapping
worker.mjs   Cloudflare Worker entry (translates Request/Response)
lambda.mjs   AWS Lambda entry, function URL, payload 2.0 (translates event/result)
tests/       node --test "factory-dev/github-app/auth-helper/tests/*.test.mjs"
```

## Behaviour

- `POST` with `Content-Type: application/json` and `{"code": "<code>"}`. Answer: `{"access_token", "token_type": "bearer", "expires_in"?}`. The refresh token is not passed on.
- Only the configured origin may call it. Any other origin, or none, gets `403` with no CORS headers. CORS is sent only for that one origin (never `*`). `OPTIONS` from it gets the preflight answer; other methods get `405`.
- Errors are short codes only: `invalid_code` (400), `helper_misconfigured` (500), `not_configured` (500), `bad_request` (400), `github_error`, `github_bad_response`, `github_unreachable` (502). GitHub's own text is never passed on.
- Stores nothing. Nothing is logged: no code, token or secret reaches a log line (a test checks it).

## Settings

| Name | Kind | Value |
|---|---|---|
| `CLIENT_ID` | variable | the App's client ID (public) |
| `CLIENT_SECRET` | secret | the App's client secret (`wrangler secret put CLIENT_SECRET`, or Secrets Manager/SSM into the Lambda environment) |
| `DASHBOARD_ORIGIN` | variable | the dashboard's origin only, e.g. `https://acme.github.io` (no path) |

Lambda: leave the function URL's own CORS setting off; the helper sends the CORS headers itself.

## Wiring it to the dashboard

1. In the App's settings, the callback URL is `<dashboard address>/auth/callback` (the manifest has it). The dashboard ships a tiny page there that passes `code` and `state` to its main page.
2. Give `engine-pages` (or `config.json`) `auth_helper_url` (the helper's address) and `client_id`. `engine-pages` also adds the helper's origin to `connect-src` in the page's content security policy. If you deploy the dashboard some other way, add that origin to the `connect-src` list in `index.html` yourself, or the browser blocks the call.
