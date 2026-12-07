# template/

The contents of a client's factory repo (`<client>-factory`), published as the `factory-template` repo (ARCHITECTURE.md §3.3).

## Contents (target)

```
factory.yml                      the only file that really differs per client
.github/workflows/factory-*.yml  thin callers (5–15 lines) into the client's engine mirror
.github/ISSUE_TEMPLATE/          feature.yml, bug.yml, change.yml
.github/CODEOWNERS               who approves specs, and who owns /security/ and /factory.yml
runners/README.md                optional self-hosted factory-verify runners (CodeBuild, ARC)
security/pentest-authorization.md
README.md                        client-facing: setup link and steps (mirrors CLIENT-SETUP.md)
```

Start from `software-factory/examples/` (factory.yml, workflows, ISSUE_TEMPLATE, pentest-authorization.md).

## Pen-test authorization: who can change what

A pen test runs only when `security/pentest-authorization.md` was merged by a pull request approved by a member of `pentest.approved_by`. The approving team, the scope hosts and `allow_extra` come only from `factory.yml`, never from the authorization file. So the two must be protected the same way:

1. Replace `OWNER/security` in `.github/CODEOWNERS` with your security team (lines for `/security/` and `/factory.yml`) and set the same team as `pentest.approved_by` in `factory.yml`.
2. In branch protection of the default branch turn on "Require review from Code Owners", so nobody can merge a change to `factory.yml` or `security/` without that team.

Without step 2 an author could change the team or the hosts in the same pull request they want approved.

## Rules

- Keep callers thin: no logic here, only `uses: <org>/factory-engine/...@v1` plus inputs and secrets.
- Every field in `factory.yml` must validate against `engine/schemas/factory.schema.json`.
- Changes here reach new clients only. Existing clients get engine updates automatically, but template changes need a migration note and an upgrade PR (RELEASE.md).

## CI and release

CI: `actionlint`, schema validation of `factory.yml`, and a smoke test that creates a repo from the template and runs the setup workflow against a test org. Published by syncing this folder to `factory-template` on each release. See RELEASE.md.
