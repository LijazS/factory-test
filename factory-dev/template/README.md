# template/

The contents of a client's factory repo (`<client>-factory`), published as the `factory-template` repo (ARCHITECTURE.md §3.3).

## Contents (target)

```
factory.yml                      the only file that really differs per client
.github/workflows/factory-*.yml  thin callers (5–15 lines) into the client's engine mirror
.github/ISSUE_TEMPLATE/          feature.yml, bug.yml, change.yml
.github/CODEOWNERS               who approves specs, and who owns /security/, /factory.yml, CODEOWNERS itself and .github/workflows/
runners/README.md                optional self-hosted factory-verify runners (CodeBuild, ARC)
security/pentest-authorization.md
README.md                        client-facing: setup link and steps (mirrors CLIENT-SETUP.md)
```

Start from `software-factory/examples/` (factory.yml, workflows, ISSUE_TEMPLATE, pentest-authorization.md).

## Pen-test authorization: who can change what

A pen test runs only when `security/pentest-authorization.md` was merged by a pull request approved by a member of `pentest.approved_by`. The approving team, the scope hosts and `allow_extra` come only from `factory.yml`, never from the authorization file. So the two must be protected the same way:

1. Replace `OWNER/security` in `.github/CODEOWNERS` with your security team (lines for `/security/`, `/factory.yml`, `/.github/CODEOWNERS` and `/.github/workflows/`) and set the same team as `pentest.approved_by` in `factory.yml`. CODEOWNERS and the workflows are on the list so a pull request cannot drop the rules or add a workflow that runs with the factory's keys on one ordinary review.
2. In branch protection of the default branch turn on "Require review from Code Owners", so nobody can merge a change to `factory.yml`, `security/`, CODEOWNERS or the workflows without that team.
3. Create the GitHub environment **`pentest`** (Settings, Environments) and under "Deployment branches and tags" choose "Selected branches and tags": the default branch only. Move the pen-test secrets (`ANTHROPIC_API_KEY`, `PENTEST_CREDENTIALS`, and `FACTORY_APP_ID` / `FACTORY_APP_PRIVATE_KEY` if you want them out of repository scope; an environment secret overrides a repository secret of the same name) into that environment and delete the repository-level copies of `PENTEST_CREDENTIALS`. `engine-pentest.yml` puts all three of its jobs in this environment, so a pen test started from any other branch is refused before a job starts, and a branch cannot read the pen-test secrets. If your first run cannot see an environment secret (GitHub resolves them for the job's environment, but check this once with the authorization check), set the repository-level secret instead and rely on the branch restriction alone. Required reviewers on the environment are optional; with them each of the three jobs waits for an approval.

Without step 2 an author could change the team or the hosts in the same pull request they want approved. Without step 3 a pen test can be started from a branch, and the pen-test secrets are readable by any workflow of the repository. The workflow also checks out the default branch explicitly, so even a run started from another ref uses the default branch's engine code, `factory.yml` and authorization file.

How the pen test limits what a taken-over engine can do (`engine-pentest.yml`, CONTRACTS.md section 25): the job that runs the engine holds no App key and no write token; a separate job on a fresh runner re-validates the findings (scope, redaction, fingerprints, drop count) and is the only one that writes issues and `factory-data`. The default engine is PentAGI (`pentest.engine: pentagi`; ADR-039): it runs without the Docker socket and with all capabilities dropped, so the egress lock is a real control. Strix stays selectable (`pentest.engine: strix` or the `engine` input of `factory-pentest`); it needs the Docker socket, which is root on its runner, so for Strix the lock is best effort: use an ephemeral runner (`runners/README.md`).

## Identity: choose a mode (ADR-040)

Nothing needs to be installed from outside your organisation. The workflows use the built-in `GITHUB_TOKEN` by default. To use your own identity, set the repository variable `FACTORY_IDENTITY` (Settings, Secrets and variables, Actions, Variables):

| Value | Who the workflows write as | You add |
|---|---|---|
| `github-token` (default, also when unset) | the workflow's built-in token | nothing |
| `client-app` | your own GitHub App | secrets `FACTORY_APP_ID`, `FACTORY_APP_PRIVATE_KEY` |
| `client-token` | an account you own (a service account's fine-grained token) | secret `FACTORY_CLIENT_TOKEN` |

- Keep the default when the factory lives in the app repo. You need `client-app` or `client-token` for other app repos, a holdout repo, runbooks or releases in other repos, Dependabot alerts, and the `sync-engine` workflow (it writes workflow files in your engine mirror).
- A step that needs your own identity and finds the default stops at once with a message that says so. Workflow-file changes can also be made by a named person in Claude Code (Person mode).
- With `client-token`, the factory's comments are trusted from that token's own user, so use a dedicated account. With `client-app` they come from `<your-app>[bot]`.
- The callers pass `FACTORY_APP_ID`, `FACTORY_APP_PRIVATE_KEY` and `FACTORY_CLIENT_TOKEN` explicitly; a secret you did not set is just empty.

## Engine access and the dashboard address (ADR-039)

- **Private engine copy.** Packaged workflows fetch your engine repo (`<org>/factory-engine`) at run time. If the repo is private, use `FACTORY_IDENTITY` `client-app` and install your App on it too: each job (or, for jobs that run agents or untrusted code, a separate `engine-fetch` job that passes the engine on as an artifact) mints a short-lived token with `contents: read` on that one repo (only in `client-app` mode) and checks the engine out with it. In the other modes, or with a public engine, the default `github.token` is used (a private engine then needs the repo's Actions access setting; to verify, build/ISSUES.md). The App key is passed only to the token step, never in env.
- **Dashboard domain (recommended, not required).** On `<org>.github.io` the dashboard shares an origin with every other Pages site of the org. Give it a custom domain (Settings, Pages, Custom domain; add the DNS record; enforce HTTPS). The dashboard holds no token, so the risk is smaller than it was, but the snapshot is readable by any script on that origin. `factory-setup` shows a `warn` item until you do; the dashboard keeps working on github.io.

## Trust ladder and learnings (`factory-ladder.yml`)

The workflow runs daily and by hand. It measures each kind of work (bug, sec-fix, feature, migrate-ci ...) from receipts and opens **one pull request** on `factory.yml` when a kind has earned the next level, or lost one. It never merges. CODEOWNERS of `/factory.yml` approve, as for every other change to the controls.

- Where the level lives: `apps[].autonomy.mode` for the app, `apps[].autonomy.kinds.<kind>` for one kind. The workflow changes only the `kinds` line.
- Thresholds (optional, `ladder` in `factory.yml`): `promote.<level>` with `min_changes` (clean merged changes in a row), `min_accepted_share` and `clean_days`. Defaults for `pass-on-its-own`: 50, 0.9 and 30. `never_promote: [feature]` keeps a kind at review for good.
- A revert, a deleted test or a failed spot check lowers the kind at once (the factory reads a record on the `factory-data` branch) and opens the pull request that makes it permanent.
- It opens pull requests with the built-in token only when the repository setting "Allow GitHub Actions to create and approve pull requests" is on (Settings, Actions, General).
- **Learnings.** The same run proposes team rules from review comments of people with write access as one pull request on `.factory/learnings/<topic>.md`. Merge it to approve; edit or close to change or reject. Merged rules reach the agents that write code or specs in a clearly marked block. `/.factory/` is in CODEOWNERS.

## Rules

- Keep callers thin: no logic here, only `uses: <org>/factory-engine/...@v1` plus inputs and secrets.
- Every field in `factory.yml` must validate against `engine/schemas/factory.schema.json`.
- Changes here reach new clients only. Existing clients get engine updates automatically, but template changes need a migration note and an upgrade PR (RELEASE.md).

## CI and release

CI: `actionlint`, schema validation of `factory.yml`, and a smoke test that creates a repo from the template and runs the setup workflow against a test org. Published by syncing this folder to `factory-template` on each release. See RELEASE.md.
