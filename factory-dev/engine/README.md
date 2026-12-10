# engine/

The product: everything that runs inside the client's GitHub Actions.

## Contents (target layout, ARCHITECTURE.md §3.1)

```
(repo root) .github/workflows/engine-*.yml   reusable workflows during development (ADR-028)
actions/             composite actions: load-config, identity, bundle-runner, set-status, checkout-targets, publish; sensors (sensors.js, run by engine-sensors.yml)
bundles/             agent bundles: intake, spec, dev, slop-guard, bugfix, vuln-scan, pentest, sec-fix, release, report, migrate-ci
migrate/             GitLab CI to GitHub Actions converter (used by the migrate-ci bundle and runtime/local.py)
runtime/             adapters (claude-code, script, fake) and local.py (run a lane in your own checkout)
schemas/             factory.schema.json, bundle.schema.json, result.schema.json
runner-images/       Dockerfiles for verify and pentest runners
```

Note (ADR-028): GitHub only calls reusable workflows from the repo root, so during development they live in the root `.github/workflows/` as `engine-<stage>.yml`, and reference actions as `./factory-dev/engine/actions/<name>`. The dogfood caller `.github/workflows/factory-intake.yml` runs them in this repo. The release pipeline moves and rewrites them for `factory-engine`.

## Identity (ADR-040)

The built-in `GITHUB_TOKEN` is the default. The repository variable `FACTORY_IDENTITY` switches a repo to the client's own identity: `github-token` (default), `client-app` (the client's own GitHub App; secrets `FACTORY_APP_ID`, `FACTORY_APP_PRIVATE_KEY`) or `client-token` (a token the client owns; secret `FACTORY_CLIENT_TOKEN`).

`actions/identity` (action.yml + `identity.js`) replaces the old "Pick the token" steps. Every job that writes has one identity step, after the checkout. This is the normal token step; it returns the built-in token unless the client chose another mode. The App token step before it exists only for `client-app` mode and runs only then (`if: env.HAS_APP == 'true'`); in the default mode its outputs are empty and unused:

```yaml
- name: Pick the identity
  id: token
  uses: ./factory-dev/engine/actions/identity
  with:
    mode: ${{ vars.FACTORY_IDENTITY }}
    app-token: ${{ steps.app-token.outputs.token }}      # client-app only: the output of the create-github-app-token step (id app-token)
    app-slug: ${{ steps.app-token.outputs.app-slug }}   # client-app only
    client-token: ${{ secrets.FACTORY_CLIENT_TOKEN }}
    fallback-token: ${{ github.token }}
    needs: cross-repo                                    # only what the job really needs; empty otherwise
```

Later steps use `steps.token.outputs.token`. The action also sets `FACTORY_BOT_LOGIN` (`github-actions[bot]`, `<app-slug>[bot]`, or the client token's user from `GET /user`). `needs` is a comma list from `cross-repo`, `workflow-files`, `ruleset-bypass`, `dependabot-alerts`, `variables-write`, `pages-write`; in `github-token` mode a need stops the step with a message that points to the client modes or to Person mode. Tokens are masked and never printed. Details: CONTRACTS.md section 10. Tests: `tests/identity.test.js` (the action) and `tests/test_identity_workflows.py` (every workflow).

## Read before changing

- **`CONTRACTS.md`**: the fixed interfaces between bundles, the runner, adapters, `result.json` and the publish action. Read it before touching any of them.
- Workflows and state: ARCHITECTURE.md §5–§6. Bundles: BUNDLES.md and ARCHITECTURE.md §8. Security model: §13. Sensors: SELF-RUNNING.md.
- Every bundle validates its `result.json` against `schemas/result.schema.json`; every config read goes through `load-config`.

## Rules

- Least privilege: each job's `permissions:` block asks for only what it needs, and in `client-app` mode its App token asks for the same with `permission-*`.
- Tokens come from the `identity` action only (below). No step reads an App token itself, and none falls back with `|| github.token`.
- Pin third-party actions by commit SHA.
- Keep workflows thin; logic goes in actions or bundles where it can be tested.

## CI and release

CI: `actionlint`, `zizmor`, schema validation, bundle tests against a fixture repo. Released as semver tags (`v1.4.0` plus moving `v1`). See RELEASE.md.
