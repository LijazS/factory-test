# Client setup

> **Round 4 (December 2026):** steps 2–4b (create and install the App, App secrets, sign-in helper) are dropped by ADR-040 and ADR-041. This guide is rewritten in phase T7 of [build/PLAN-ROUND4.md](../../build/PLAN-ROUND4.md).

How a client goes from nothing to a working factory. Target: **under one day**, most of it waiting for approvals inside their own company.

Who should do it: a GitHub organisation owner (for the App) plus a platform engineer (for runners and model access).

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

> **Easiest path:** after step 1, open the factory's dashboard and follow the **setup wizard** — it walks through every step below with buttons, using a temporary setup token until the App exists, then switches everyone to **Sign in with your factory App** (see [DASHBOARD.md §0](DASHBOARD.md#0-how-you-use-it--a-walkthrough) and [§5.1](DASHBOARD.md#51-setup-wizard)). The manual steps below are what the wizard does for you.

### 1. Create the factory repo

- From `factory-template`, click **Use this template** → create a **private** repo, e.g. `acme-factory`.

### 2. Create the GitHub App (one click)

- Open the setup link in the template README. It posts our App manifest ([example](../examples/github-app-manifest.json)) to GitHub.
- GitHub shows the permissions; the org owner clicks **Create GitHub App**.
- Save the **App ID** and **download the private key**.

### 3. Install the App

- Install it on the org, choosing **Only select repositories**: the factory repo + each app repo the factory should work on.
- Adding a microservice later: add the repo to the installation and to `factory.yml`.

### 4. Add secrets to the factory repo

| Secret | Value |
|---|---|
| `FACTORY_APP_ID` | App ID |
| `FACTORY_APP_PRIVATE_KEY` | Contents of the `.pem` |
| `FACTORY_APP_CLIENT_ID` | App client ID (public; also written into the dashboard config) |
| `FACTORY_APP_CLIENT_SECRET` | App client secret (used only to deploy the sign-in helper) |
| `FACTORY_AWS_ROLE_ARN` | (Bedrock) IAM role trusted for GitHub OIDC from this repo |
| `FACTORY_MODEL_API_KEY` | (only if not using OIDC) |
| `JIRA_API_TOKEN` | (optional) |
| `SLACK_WEBHOOK_URL` | (optional) |

### 4b. Deploy the dashboard sign-in helper

Actions → **factory-auth-helper** → Run (choose AWS or Cloudflare). It deploys the small function that lets people **Sign in with** the factory App, restricted to the dashboard's address, and records its URL in `factory.yml`.

### 5. Run the setup workflow

Actions → **factory-setup** → Run. It:

- creates the engine mirror repo (or verifies it exists) and syncs the configured version,
- creates labels and issue templates,
- protects `main` and requires `CODEOWNERS` review on `specs/**`,
- creates environment `production` (you add the required reviewers),
- enables Pages for the dashboard,
- scans the installed app repos and opens a PR with a **draft `factory.yml`** (detected stacks and build/test commands).

### 6. Review and merge the draft `factory.yml`

Check build/test commands, staging URLs, model IDs, budgets, and which bundles are enabled. See [examples/factory.yml](../examples/factory.yml).

### 7. (Optional) Self-hosted runners

| Label | Purpose | Network |
|---|---|---|
| `factory-verify` | Scans needing internal access | Internal registries, staging |
| `factory-pentest` | Pen testing — **ephemeral** | Egress only to `pentest.scope` hosts + model endpoint |
| `factory-ops` | Argo CD / Grafana / PagerDuty / Sentry sync, approved runbook actions, drills | Those tools only; cloud role with no delete or permission-change rights |

On AWS, CodeBuild-hosted GitHub Actions runners or Actions Runner Controller on EKS both work.

### 7b. Holdout repo for hidden tests

Create a private repo (e.g. `acme-factory-holdouts`) that only the QA team and the factory App can access, and add it to the App installation. The factory gives it only to the model-free `verify` job, never to agents.

### 7c. Rulesets on app repos

The setup workflow creates two rulesets on each app repo's default branch: `factory-checks` (required checks, no bypass) and `human-review` (required approvals; the factory App is added as bypass only for apps whose mode is *Pass on its own*).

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

Use a fine-grained token limited to the factory repo.

### 10. Shadow mode, then live

- Set `policies.mode: shadow` for the first week: everything runs, but app PRs are opened as **drafts** labelled `factory-shadow`. Teams judge quality without risk.
- Review the first weekly report together.
- Switch to `policies.mode: live`.

---

## Day-2 operations

| Task | How |
|---|---|
| Upgrade engine | Merge the "Update engine to vX" PR in the mirror |
| Add a repo | Add to App installation + `factory.yml` |
| Change a bundle version | Edit `bundles:` in `factory.yml` |
| Pause the factory | Set `policies.mode: paused` (runs exit immediately) |
| Rotate App key | Generate new key in App settings → update secret → delete old key |
| Rotate client secret | Generate new secret in App settings → update secret → re-run `factory-auth-helper` |
| Remove someone's access | Remove them from the GitHub team/repo; their dashboard access ends with it |
| Offboard | Uninstall App, archive factory repo; app repos are unaffected |
