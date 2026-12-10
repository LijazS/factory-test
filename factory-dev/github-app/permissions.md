# GitHub App permissions and events

The factory App is private and created by the client from `manifest.json` (ADR-006; client-app mode, ADR-040 and ADR-041). It is used by workflows only: there is no sign-in, no OAuth callback and no setup wizard, so the manifest has no `redirect_url`, `callback_urls` or `request_oauth_on_install`. It asks for the fewest permissions that let every lane work. The engine mints a short-lived token per job with `actions/create-github-app-token` and asks for only the permissions that job needs (ADR-031, CONTRACTS.md section 10). Each permission below is listed with the lane that needs it and why.

**A permission change is a breaking change for clients** (RELEASE.md, permission-change SOP). Add a row here and in `manifest.json` in the same change; `engine/tests/test_github_app_manifest.py` fails when they differ.

## Repository permissions

| Permission | Level | Lane | Why |
|---|---|---|---|
| `metadata` | read | all | GitHub requires it on every App. Reads repo names and default branches. |
| `contents` | write | spec, build, fix, record-activity | Spec lane writes the spec branch in the factory repo. Build and fix write `factory/<issue>-<slug>` branches in the app repos through the Git data API. The activity log branch `factory-data` is written in the factory repo. |
| `pull_requests` | write | spec, build, fix, review, reconcile | Opens and updates spec and code pull requests, rewrites the sibling block, posts the review, marks a draft set ready. |
| `issues` | write | intake, spec, build, fix, reconcile, command | Creates labels, writes the one status comment per work item, closes done items. The command workflow replies to a `/factory` comment. Pull request comments use the same permission. |
| `checks` | write | reconcile, review, verify | Reads check runs on every sibling pull request to decide "all green". Verify writes the check run `factory/verify` with the hidden-test result; write access is needed by the verify lane only. |
| `actions` | write | intake, command | Intake and the `/factory` command workflow start the spec, build, fix, investigate or QA workflow (`workflow_dispatch`). |
| `security_events` | read | sensors, scan | Reads code-scanning alerts. Requested only by the alerts token step of `engine-sensors.yml` (polled repos) and of `engine-scan.yml` (the scanned repo, used by the alert-import step alone). |
| `vulnerability_alerts` | read | sensors, scan | Reads Dependabot alerts. Requested together with `security_events`, in the same two token steps and nowhere else. |
| `variables` | write | command | `/factory stop` and `/factory resume-line` set and clear the repository variable `FACTORY_STOP` (ADR-041). The built-in token cannot write variables, so only `engine-command.yml` asks for it, in one token step, and only when the parsed command needs it. |
| `pages` | write | setup | `engine-setup.yml` enables GitHub Pages (build type GitHub Actions) with a token minted for that one job step, scoped to the factory repo (`read` in check mode). |
| `workflows` | write | upgrade (sync-engine) | Lets the update pull request change files under `.github/workflows/` in the engine mirror. Requested only by the mirror token step of the template `sync-engine.yml`, scoped to the mirror repo with `contents` and `pull_requests` write. |

Added by ADR-038 (a permission change, see below): `security_events`, `vulnerability_alerts`, `variables`, `pages`, `workflows`. Each is requested only by the job named in its row; no other job asks for it. Until an org owner approves them in the App settings, the lane that needs them stays off (the token step fails softly and the report or notice says what to do) and nothing else breaks.

Not requested: `administration`, `secrets`, `members`, `deployments`, `statuses`. Agents cannot change repo settings or secrets. The review rule on `specs/` needs `administration`, so setup creates it only with the optional `FACTORY_SETUP_TOKEN` and otherwise reports it as a manual step. Model keys are set up by people (CLIENT-SETUP.md). `workflows: write` is the most powerful addition: it is requested only for the engine mirror, in the sync-engine job, and no agent run sees that token.

## Events

The App's webhook is off (`hook_attributes.active` is false): the factory runs no server. Engine runs start from GitHub Actions triggers of the same names in the caller workflows. The events are declared so a client who later turns a webhook on does not need a new permission grant.

| Event | Lane | Why |
|---|---|---|
| `issues` | intake | A new issue starts intake. |
| `issue_comment` | spec, build, fix | `/factory spec`, `/factory build`, `/factory revise` and `/factory qa` comments. |
| `pull_request` | build, review | A merged spec pull request starts the build (gate 1). A new or updated factory pull request starts the review. |
| `pull_request_review` | build, fix, reconcile | Review feedback feeds a revise run. Approvals and requested changes show up on the dashboard (through the snapshot). |
| `check_suite` | reconcile | A finished check suite is the signal that a sibling set may now be all green. |
