# github-app/

> **Round 4 (December 2026):** no longer part of the default install (ADR-040). Kept only for the optional `client-app` mode; the sign-in helper moves to `archive/` in phase T2.

Everything the client needs to create and use **their own private** factory GitHub App (ADR-006, ADR-019; ARCHITECTURE.md §7).

## Contents

```
manifest.json        App manifest: name, permissions, events, callback URL (start from software-factory/examples/github-app-manifest.json)
permissions.md       Every permission and event, which lane needs it, and why
auth-helper/         Dashboard sign-in helper: AWS Lambda and Cloudflare Worker versions (start from software-factory/examples/auth-helper/handler.mjs)
```

## Rules

- We never hold client keys: the client creates the App from the manifest in their own org.
- Ask for the fewest permissions; tie each one to a lane so clients can see what turning a lane on grants (SELF-RUNNING.md).
- The sign-in helper stores nothing and accepts calls only from the dashboard's origin.

## CI and release

CI: manifest validated against GitHub's manifest format, helper unit tests, a check that every permission in `manifest.json` is listed in `permissions.md`. Released inside each engine release. **A permission change is a breaking change for clients**: it needs the permission-change SOP in RELEASE.md.
