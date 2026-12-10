# github-app/

> **Optional (ADR-040, ADR-041).** Not part of the default install: the factory uses the workflow's built-in token. This folder is only for the `client-app` identity mode, where a client creates **their own** private GitHub App for cross-repo work, workflow-file changes or unattended merges.

What the client needs to create and use that App (ADR-006; ARCHITECTURE.md §7).

## Contents

```
manifest.json        App manifest: name, permissions, events. Workflow permissions only: no user sign-in, no callback or redirect URL
permissions.md       Every permission and event, which lane needs it, and why
```

The dashboard sign-in helper (`auth-helper/`) and the dashboard's sign-in code were removed with ADR-041 and are in `archive/` at the repo root, for reference only.

## Rules

- We never hold client keys: the client creates the App from the manifest in their own org, installs it, and puts `FACTORY_APP_ID` and `FACTORY_APP_PRIVATE_KEY` in their repo secrets. They then set the repository variable `FACTORY_IDENTITY` to `client-app` (`factory-dev/template/README.md`).
- Ask for the fewest permissions; tie each one to a lane so clients can see what turning a lane on grants (SELF-RUNNING.md).
- The App is used one way: workflows mint a short-lived token per job. People never sign in with it.

## CI and release

CI (`ci-github-app`): manifest validation and a check that every permission in `manifest.json` is listed in `permissions.md`. Shipped inside each engine release (`github-app.tar.gz`). **A permission change is a breaking change for clients who use the App**: it needs the permission-change SOP in RELEASE.md.
