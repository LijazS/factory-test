# template/

The contents of a client's factory repo (`<client>-factory`), published as the `factory-template` repo (ARCHITECTURE.md §3.3).

## Contents (target)

```
factory.yml                      the only file that really differs per client
.github/workflows/factory-*.yml  thin callers (5–15 lines) into the client's engine mirror
.github/ISSUE_TEMPLATE/          feature.yml, bug.yml, change.yml
.github/CODEOWNERS               who approves specs
runners/README.md                optional self-hosted factory-verify runners (CodeBuild, ARC)
security/pentest-authorization.md
README.md                        client-facing: setup link and steps (mirrors CLIENT-SETUP.md)
```

Start from `software-factory/examples/` (factory.yml, workflows, ISSUE_TEMPLATE, pentest-authorization.md).

## Rules

- Keep callers thin: no logic here, only `uses: <org>/factory-engine/...@v1` plus inputs and secrets.
- Every field in `factory.yml` must validate against `engine/schemas/factory.schema.json`.
- Changes here reach new clients only. Existing clients get engine updates automatically, but template changes need a migration note and an upgrade PR (RELEASE.md).

## CI and release

CI: `actionlint`, schema validation of `factory.yml`, and a smoke test that creates a repo from the template and runs the setup workflow against a test org. Published by syncing this folder to `factory-template` on each release. See RELEASE.md.
