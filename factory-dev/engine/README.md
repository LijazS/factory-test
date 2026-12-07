# engine/

The product: everything that runs inside the client's GitHub Actions.

## Contents (target layout, ARCHITECTURE.md §3.1)

```
(repo root) .github/workflows/engine-*.yml   reusable workflows during development (ADR-028)
actions/             composite actions: load-config, app-token, bundle-runner, set-status, checkout-targets, publish; sensors (sensors.js, run by engine-sensors.yml)
bundles/             agent bundles: intake, spec, dev, slop-guard, bugfix, vuln-scan, pentest, sec-fix, release, report
schemas/             factory.schema.json, bundle.schema.json, result.schema.json
runner-images/       Dockerfiles for verify and pentest runners
```

Note (ADR-028): GitHub only calls reusable workflows from the repo root, so during development they live in the root `.github/workflows/` as `engine-<stage>.yml`, and reference actions as `./factory-dev/engine/actions/<name>`. The dogfood caller `.github/workflows/factory-intake.yml` runs them in this repo. The release pipeline moves and rewrites them for `factory-engine`.

## Read before changing

- **`CONTRACTS.md`**: the fixed interfaces between bundles, the runner, adapters, `result.json` and the publish action. Read it before touching any of them.
- Workflows and state: ARCHITECTURE.md §5–§6. Bundles: BUNDLES.md and ARCHITECTURE.md §8. Security model: §13. Sensors: SELF-RUNNING.md.
- Every bundle validates its `result.json` against `schemas/result.schema.json`; every config read goes through `load-config`.

## Rules

- Least privilege: each job asks `app-token` for only the permissions it needs.
- Pin third-party actions by commit SHA.
- Keep workflows thin; logic goes in actions or bundles where it can be tested.

## CI and release

CI: `actionlint`, `zizmor`, schema validation, bundle tests against a fixture repo. Released as semver tags (`v1.4.0` plus moving `v1`). See RELEASE.md.
