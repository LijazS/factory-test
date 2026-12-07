# GitHub App permissions and events

The factory App is private and created by the client from `manifest.json` (ADR-006, ADR-019). It asks for the fewest permissions that let every lane work. The engine mints a short-lived token per job with `actions/create-github-app-token` and asks for only the permissions that job needs (ADR-031, CONTRACTS.md section 10). Each permission below is listed with the lane that needs it and why.

**A permission change is a breaking change for clients** (RELEASE.md, permission-change SOP). Add a row here and in `manifest.json` in the same change; `engine/tests/test_github_app_manifest.py` fails when they differ.

## Repository permissions

| Permission | Level | Lane | Why |
|---|---|---|---|
| `metadata` | read | all | GitHub requires it on every App. Reads repo names and default branches. |
| `contents` | write | spec, build, fix, record-activity | Spec lane writes the spec branch in the factory repo. Build and fix write `factory/<issue>-<slug>` branches in the app repos through the Git data API. The activity log branch `factory-data` is written in the factory repo. |
| `pull_requests` | write | spec, build, fix, review, reconcile | Opens and updates spec and code pull requests, rewrites the sibling block, posts the review, marks a draft set ready. |
| `issues` | write | intake, spec, build, fix, reconcile, dashboard | Creates labels, writes the one status comment per work item, closes done items. The dashboard's "new request" creates an issue. Pull request comments use the same permission. |
| `checks` | write | reconcile, review, verify | Reads check runs on every sibling pull request to decide "all green". Verify writes the check run `factory/verify` with the hidden-test result; write access is needed by the verify lane only. |
| `actions` | write | intake, dashboard | Intake starts the spec or fix workflow (`workflow_dispatch`). The dashboard Refresh button starts the reconcile workflow. |

Not requested: `administration`, `secrets`, `workflows`, `members`, `pages`, `deployments`, `statuses`. Agents cannot change workflow files, repo settings or secrets. Pages and model keys are set up by people (CLIENT-SETUP.md).

## Events

The App's webhook is off (`hook_attributes.active` is false): the factory runs no server. Engine runs start from GitHub Actions triggers of the same names in the caller workflows. The events are declared so a client who later turns a webhook on does not need a new permission grant.

| Event | Lane | Why |
|---|---|---|
| `issues` | intake | A new issue starts intake. |
| `issue_comment` | spec, build, fix | `/factory spec`, `/factory build`, `/factory revise` and `/factory qa` comments. |
| `pull_request` | build, review | A merged spec pull request starts the build (gate 1). A new or updated factory pull request starts the review. |
| `pull_request_review` | build, fix, reconcile | Review feedback feeds a revise run. Approvals and requested changes show up on the dashboard. |
| `check_suite` | reconcile | A finished check suite is the signal that a sibling set may now be all green. |
