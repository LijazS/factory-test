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

How the pen test limits what a taken-over engine can do (`engine-pentest.yml`, CONTRACTS.md section 25): the job that runs the engine holds no App key and no write token; a separate job on a fresh runner re-validates the findings (scope, redaction, fingerprints, drop count) and is the only one that writes issues and `factory-data`. Strix needs the Docker socket, which is root on its runner, so the egress lock is best effort for Strix: use an ephemeral runner (`runners/README.md`).

## Rules

- Keep callers thin: no logic here, only `uses: <org>/factory-engine/...@v1` plus inputs and secrets.
- Every field in `factory.yml` must validate against `engine/schemas/factory.schema.json`.
- Changes here reach new clients only. Existing clients get engine updates automatically, but template changes need a migration note and an upgrade PR (RELEASE.md).

## CI and release

CI: `actionlint`, schema validation of `factory.yml`, and a smoke test that creates a repo from the template and runs the setup workflow against a test org. Published by syncing this folder to `factory-template` on each release. See RELEASE.md.
