# engine/

The product: everything that runs inside the client's GitHub Actions.

## Contents (target layout, ARCHITECTURE.md §3.1)

```
.github/workflows/   reusable workflows (workflow_call): intake, spec, build, verify, fix, release, reconcile, report, sensors
actions/             composite actions: load-config, app-token, bundle-runner, set-status, checkout-targets, publish
bundles/             agent bundles: intake, spec, dev, slop-guard, bugfix, vuln-scan, pentest, sec-fix, release, report
schemas/             factory.schema.json, bundle.schema.json, result.schema.json
runner-images/       Dockerfiles for verify and pentest runners
```

Note: inside this monorepo the reusable workflows live under `engine/.github/workflows/` as source. GitHub only runs workflows from the repo root, so tests call them through fixture workflows in the root `.github/workflows/` until the Phase 7 split.

## Read before changing

- Workflows and state: ARCHITECTURE.md §5–§6. Bundles: BUNDLES.md and ARCHITECTURE.md §8. Security model: §13. Sensors: SELF-RUNNING.md.
- Every bundle validates its `result.json` against `schemas/result.schema.json`; every config read goes through `load-config`.

## Rules

- Least privilege: each job asks `app-token` for only the permissions it needs.
- Pin third-party actions by commit SHA.
- Keep workflows thin; logic goes in actions or bundles where it can be tested.

## CI and release

CI: `actionlint`, `zizmor`, schema validation, bundle tests against a fixture repo. Released as semver tags (`v1.4.0` plus moving `v1`). See RELEASE.md.
