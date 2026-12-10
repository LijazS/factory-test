# Client setup

How a client goes from nothing to a working factory. Target: **under one day**, most of it waiting for approvals inside their own company. Nothing is installed from outside the client's organisation (ADR-040): the workflows use the built-in token, and the dashboard needs no sign-in (ADR-041).

Who should do it: a GitHub organisation admin or repo admin, plus a platform engineer (for runners and model access). With a UST delivery engagement, UST engineers do these steps with you.

---

## Prerequisites

| Need | Why |
|---|---|
| GitHub Team or Enterprise plan | Private-repo Pages, environments with required reviewers, private reusable workflows. On GitHub Free, host the dashboard build yourself (ADR-027) |
| Model access (Bedrock, Vertex, or API key) | Agents need a model |
| An AWS/GCP role for OIDC (recommended) | No long-lived cloud keys in GitHub |
| A staging environment with a version endpoint | Factory detects deployments and tests there |
| (Optional) Ability to run self-hosted runners | Scans that reach internal systems; pen testing |
| (Optional) Jira admin | Intake automation rule |

---

## Steps

> **Dashboard:** there is no wizard, no sign-in and no setup token. After step 4 the dashboard publishes itself: run **factory-pages** once (or wait up to 15 minutes), then open the Pages address. Its Setup page shows the result of the latest `factory-setup` run. Every button on it opens GitHub (see [DASHBOARD.md §6](DASHBOARD.md#6-actions-handoff-links)).

### 1. Create the factory repo

- From `factory-template`, click **Use this template** and create a **private** repo, e.g. `acme-factory`. By default the factory lives in the app repo it works on (ADR-040); for several app repos see step 7.
- Make sure the engine copy the callers point to exists in your org (`<org>/factory-engine`, private; the release's `factory-engine.tar.gz`, RELEASE.md). The `sync-engine` workflow then opens a pull request for each new release.

### 2. Choose the identity (usually: do nothing)

The workflows write with the built-in `GITHUB_TOKEN`. That is enough while the factory lives in the app repo. A client who needs other repos, a holdout repo, Dependabot alerts or the `sync-engine` workflow sets the repository variable `FACTORY_IDENTITY` (Settings, Secrets and variables, Actions, Variables) to one of:

| Value | You add |
|---|---|
| `github-token` (default, also when unset) | nothing |
| `client-app` | your **own** private GitHub App (created from `factory-dev/github-app/manifest.json` in your org; permissions in `permissions.md`) and the secrets `FACTORY_APP_ID`, `FACTORY_APP_PRIVATE_KEY` |
| `client-token` | the secret `FACTORY_CLIENT_TOKEN`, a fine-grained token of an account you own (use a dedicated service account) |

**If you use `client-token`, scope it narrowly.** The factory uses one `FACTORY_CLIENT_TOKEN` for every job that needs more than the built-in token, so a leaked token has the reach of the widest job. Keep that reach small:

1. Make a fine-grained personal access token, not a classic one. Fine-grained tokens can be [limited to specific repositories](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) and get per-permission `read` or `write` access.
2. Resource owner: your organization. Repository access: **only selected repositories**, the app repos the factory works on plus the factory repo. Never "All repositories".
3. Permissions: only what the jobs you run need. The per-job list is in [SECURITY-REVIEW.md section 4](../pilot/SECURITY-REVIEW.md#4-token-permissions-each-engine-job-requests). Leave out Administration, and add Workflows write only while you run `migrate-ci` or engine upgrades in CI.
4. Set an expiry (for example 90 days) and a calendar reminder to rotate it. Your organization can cap token lifetime and require owner approval for fine-grained tokens; turn both on.
5. Create it from a dedicated account that only has access to those repos, so the token stops working if that account loses access, and no person's own access is in the secret.

GitHub itself recommends a GitHub App, not a personal token, for long-lived integrations; if your security team prefers that, use `client-app` instead.

A step that needs more than the built-in token stops at once and says what to set. Workflow-file changes (CI migrations, engine upgrades) can also be made by a named person in Claude Code. Details: `factory-dev/template/README.md`.

### 3. Add secrets to the factory repo

| Secret | Value |
|---|---|
| `FACTORY_AWS_ROLE_ARN` | (Bedrock) IAM role trusted for GitHub OIDC from this repo |
| `ANTHROPIC_API_KEY` | (only if not using OIDC) |
| `JIRA_BASE_URL`, `JIRA_USER`, `JIRA_TOKEN` | (optional) Jira comments |
| `FACTORY_SLACK_WEBHOOK` | (optional) weekly report in Slack |
| `FACTORY_SETUP_TOKEN` | (optional) a fine-grained token with Administration write on this repo, only so setup can create the review rule for `specs/`; otherwise that rule is a manual step |
| `FACTORY_APP_ID`, `FACTORY_APP_PRIVATE_KEY` or `FACTORY_CLIENT_TOKEN` | only for a client identity (step 2) |

### 4. Run the setup workflow

Actions, **factory-setup**, Run (mode `apply`; `check` only reports). It:

- creates labels and the `factory-data` branch,
- enables Pages for the dashboard (with the built-in token this may need a client identity, or the Pages setting by hand; the report says which) and warns when the address is on `github.io` (a custom domain is recommended),
- creates a ruleset requiring `CODEOWNERS` review on `specs/**` when `FACTORY_SETUP_TOKEN` is set; otherwise it reports the manual step,
- checks which secrets are present (names only),
- opens a pull request from `setup/factory-yml` with a **draft `factory.yml`**, one app per repository it can see, in `shadow` mode.

The checklist is in the run's job summary and the `setup-report` artifact. Re-run it any time something changes.

### 5. Review and merge the draft `factory.yml`

Check build/test commands, staging URLs, model IDs, budgets, and which bundles are enabled. See [examples/factory.yml](../examples/factory.yml). Protect `main` with "Require review from Code Owners" and put your security team in CODEOWNERS (`factory-dev/template/README.md`).

### 6. Create the production environment

Settings, Environments, create **`production`** and add the required reviewers. Releases wait there for approval.

### 7. (Optional) More repos, or the factory in its own repo

When the app has several repos, or you keep the factory repo separate from the app repo, set a client identity (step 2), add each repo to its access (the App installation, or the token's repositories) and list it under `apps[].repos` in `factory.yml`. Without a client identity the factory works in one repo.

### 7a. (Optional) Self-hosted runners

| Label | Purpose | Network |
|---|---|---|
| `factory-verify` | Scans needing internal access | Internal registries, staging |
| `factory-pentest` | Pen testing — **ephemeral** | Egress only to `pentest.scope` hosts + model endpoint |
| `factory-ops` | Argo CD / Grafana / PagerDuty / Sentry sync, approved runbook actions, drills | Those tools only; cloud role with no delete or permission-change rights |

On AWS, CodeBuild-hosted GitHub Actions runners or Actions Runner Controller on EKS both work.

### 7b. Holdout repo for hidden tests

Create a private repo (e.g. `acme-factory-holdouts`) that only the QA team and the factory identity can access (this needs a client identity, step 2). The factory gives it only to the model-free `verify` job, never to agents.

### 7c. Rulesets on app repos

Create two rulesets on each app repo's default branch: `factory-checks` (required checks, no bypass) and `human-review` (required approvals). Add the factory identity as bypass of `human-review` only for apps whose mode is *Pass on its own*, and only when you chose a client identity; without one nothing auto-passes and every change is merged by a person (ARCHITECTURE.md §19.2).

### 8. (Optional) Pen-test authorization

Open a PR adding `security/pentest-authorization.md` (template provided): owner, targets, date window, allowed techniques, emergency contact. The security team approves and merges it. Without it, the pentest bundle refuses to run.

### 9. (Optional) Jira

Create a Jira Automation rule: *When issue transitions to "Ready for Factory" → Send web request* to `https://api.github.com/repos/<org>/<factory>/dispatches` with body:

```json
{
  "event_type": "jira-intake",
  "client_payload": {
    "key": "{{issue.key}}",
    "summary": "{{issue.summary}}",
    "description": "{{issue.description}}"
  }
}
```

Use a fine-grained token limited to the factory repo (it lives in Jira's automation secrets, not in the factory).

### 10. Shadow mode, then live

- Set `policies.mode: shadow` for the first week: everything runs, but app PRs are opened as **drafts** labelled `factory-shadow`. Teams judge quality without risk.
- Review the first weekly report together.
- Switch to `policies.mode: live`.

---

## Day-2 operations

| Task | How |
|---|---|
| Upgrade engine | Merge the "Update engine to vX" PR in the mirror (the `sync-engine` workflow needs a client identity, or a named person makes the change in Claude Code) |
| Add a repo | Give the client identity access to it (if you use one) and add it to `factory.yml` |
| Change a bundle version | Edit `bundles:` in `factory.yml` |
| Pause the factory | Set `policies.mode: paused` (runs exit immediately) |
| Rotate a client-app key | Generate a new key in the App settings, update `FACTORY_APP_PRIVATE_KEY`, delete the old key |
| Remove someone's access | Remove them from the GitHub team/repo; every button on the dashboard opens GitHub, which enforces it |
| Stop or resume the line | Set or delete the repository variable `FACTORY_STOP` (Settings, Secrets and variables, Actions, Variables), or comment `/factory stop` / `/factory resume-line` when a client identity is configured |
| Offboard | Remove the client App or token if you made one, archive the factory repo; app repos are unaffected |
