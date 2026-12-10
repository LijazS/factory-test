# Security review pack

For the client's security team. Every statement below is about the code in this repository as of the date of the table in section 4; file references are relative to the repo root. Where something has not been run on GitHub yet, it says so (section 12). Direction and decisions: [TRUST-FIRST.md](../docs/TRUST-FIRST.md), ADR-040 to ADR-042 in [DECISIONS.md](../docs/DECISIONS.md). Threats per boundary: [THREAT-MODEL.md](THREAT-MODEL.md).

## 1. What runs where

| What | Where | Note |
|---|---|---|
| Workflows and actions (the "engine") | The client's GitHub Actions, in the client's own repo (default topology: the factory lives in the app repo) | Plain YAML, JavaScript, Python and shell the client can read before running. |
| The AI agent | An `agent` job on a GitHub-hosted or the client's own runner | Holds the model credential and a read-only or no repository token. No write token. |
| Publishing (branch, pull request, status, receipt) | A separate `publish` job on a fresh runner | Validates the agent's output before writing anything. |
| Model | The model endpoint the client chooses (see section 6) | The factory has no model of its own. |
| Dashboard | GitHub Pages of the client's repo | Reads a snapshot published by the factory's own workflows. Holds no token (ADR-041). It reads one same-origin file and makes no API call; see [DASHBOARD.md](../docs/DASHBOARD.md). |
| Data at rest | The client's repo: issues, pull requests, and the `factory-data` branch (receipts, activity log, reports) | No database and no server of ours. |

## 2. What is installed

By default nothing from outside the client's organisation: no GitHub App of ours, no OAuth app, no hosted service, no server, no telemetry endpoint. The engine is copied into the client's own repos (or a private engine repo of the client's).

Actions the engine workflows use from outside the client: only `actions/*` (GitHub's own) at the time of writing, each pinned to a commit SHA. Check yourself:

```
grep -h 'uses:' .github/workflows/engine-*.yml | grep -v '\./' | sed 's/.*uses: *//' | sort | uniq -c
```

Last run for this pack: `actions/github-script`, `checkout`, `create-github-app-token`, `upload-artifact`, `download-artifact`, `setup-node`, `attest-build-provenance`, `setup-python`, `upload-pages-artifact`, `deploy-pages`, all with a 40-character SHA. `create-github-app-token` runs only in `client-app` mode.

## 3. Identity modes (CONTRACTS.md section 10, `factory-dev/engine/actions/identity/`)

The repository variable `FACTORY_IDENTITY` picks who the factory's writes come from.

| Mode | Token | Secrets it needs | Who approves it | Can do |
|---|---|---|---|---|
| `github-token` (default; also when unset) | The job's own `GITHUB_TOKEN`, limited by that job's `permissions:` block, expires with the job | none | nobody: nothing is installed | Everything in section 4 in **the same repo**: specs, code PRs, reviews as comments, verify, receipts, attestations, labels, comments, sensors, reports |
| `client-app` | A token minted per job from the **client's own** GitHub App | `FACTORY_APP_ID`, `FACTORY_APP_PRIVATE_KEY` | the client's admins, for an App they create | Adds cross-repo work, workflow-file changes, and (when built) unattended merges |
| `client-token` | A token the client owns, for example a service account's fine-grained token | `FACTORY_CLIENT_TOKEN` | the client | Same as `client-app`, with the token's own permissions |

Person mode is not a CI mode: a named developer in Claude Code makes workflow-file changes (CI migrations, engine upgrades) on their machine and pushes with their own access.

What the built-in token cannot do (the `identity` action fails the job early with a message, before any model runs):

| Need | Why |
|---|---|
| `cross-repo`, `workflow-files`, `ruleset-bypass`, `dependabot-alerts`, `variables-write`, `pages-write` | The identity action lists these as things the built-in token cannot do. In `github-token` mode any of them stops the step; the client modes accept them and the App's or token's own permissions decide. Several are assumptions not yet checked on GitHub (section 12). |

Every token is masked (`::add-mask::`) before anything is printed; none is echoed. Tests: `factory-dev/engine/tests/identity.test.js`, `test_identity_workflows.py` (no job makes an App token outside `client-app` mode; no untrusted job sees an App key or the client token).

## 4. Token permissions each engine job requests

Generated from `.github/workflows/engine-*.yml` by `software-factory/pilot/tools/permissions_table.py` (re-run it any time; `--write software-factory/pilot/SECURITY-REVIEW.md` refreshes this block). The `stopped` job of each workflow (the Stop the line notice) requests no permissions and is left out; the script flags any that do. "Identity step" means the job takes its token from the identity action. "Needs client identity" lists the `needs:` the job passes; "depends on run" means it is set by an expression, for example only when the target is another repo. The permission list is what the built-in token gets in `github-token` mode; the calling `factory-*.yml` job must grant at least the same, because a reusable workflow cannot hold more than its caller gives (build/ISSUES.md #66).

<!-- permissions-table:start -->
23 workflows, 55 jobs; 32 jobs request at least one `write` permission; 0 jobs have no permissions block.

| Workflow | Job | Token permissions requested | Identity step | Needs client identity |
|---|---|---|---|---|
| engine-build.yml | resolve | contents: read, issues: read, pull-requests: read | - | - |
| engine-build.yml | announce | contents: read, issues: write | yes | - |
| engine-build.yml | fetch | none | - | - |
| engine-build.yml | agent | contents: read, issues: read, pull-requests: read | - | - |
| engine-build.yml | publish | contents: write, pull-requests: write, issues: write, id-token: write, attestations: write | yes | depends on run: cross-repo |
| engine-build.yml | link | contents: read, pull-requests: write, issues: write | yes | depends on run: cross-repo |
| engine-command.yml | command | contents: read, issues: write, pull-requests: read, actions: write | yes | set at run time |
| engine-evidence.yml | evidence | contents: read, pull-requests: read, id-token: write, attestations: write | yes | - |
| engine-fix.yml | resolve | contents: read, issues: read, pull-requests: read | - | - |
| engine-fix.yml | announce | contents: read, issues: write | yes | - |
| engine-fix.yml | fetch | none | - | - |
| engine-fix.yml | agent | contents: read, issues: read, pull-requests: read | - | - |
| engine-fix.yml | publish | contents: write, pull-requests: write, issues: write, id-token: write, attestations: write | yes | depends on run: cross-repo |
| engine-fix.yml | link | contents: read, pull-requests: write, issues: write | yes | depends on run: cross-repo |
| engine-intake.yml | intake | contents: read, issues: write, actions: write | yes | - |
| engine-investigate.yml | plan | contents: read, issues: read, pull-requests: read, actions: read | yes | - |
| engine-investigate.yml | agent | contents: read | - | - |
| engine-investigate.yml | publish | contents: write, issues: write | yes | - |
| engine-jira.yml | jira | contents: read, issues: write, actions: write | yes | - |
| engine-ladder.yml | ladder | contents: write, pull-requests: write | yes | - |
| engine-migrate.yml | resolve | contents: read, issues: read | - | - |
| engine-migrate.yml | announce | contents: read, issues: write | yes | depends on run: workflow-files |
| engine-migrate.yml | fetch | none | - | - |
| engine-migrate.yml | agent | contents: read | - | - |
| engine-migrate.yml | publish | contents: write, pull-requests: write, issues: write, id-token: write, attestations: write | yes | depends on run: workflow-files |
| engine-onboard.yml | resolve | contents: read | - | - |
| engine-onboard.yml | onboard | contents: write, actions: read | yes | depends on run: cross-repo |
| engine-ops.yml | plan | contents: read, issues: write | yes | - |
| engine-ops.yml | run | contents: write, issues: write, actions: write | yes | depends on run: cross-repo |
| engine-pages.yml | deploy | contents: read, pages: write, id-token: write, actions: read, issues: read, pull-requests: read, checks: read | - | - |
| engine-pentest.yml | authorize | contents: read, pull-requests: read, issues: write | yes | - |
| engine-pentest.yml | pentest | contents: read | - | - |
| engine-pentest.yml | sync | contents: write, issues: write, actions: write | yes | - |
| engine-qa.yml | plan | contents: read, issues: write | yes | - |
| engine-qa.yml | agent | contents: read | - | - |
| engine-qa.yml | publish | contents: read, issues: write | yes | depends on run: cross-repo |
| engine-reconcile.yml | reconcile | contents: read, issues: write, pull-requests: write, checks: read, actions: write | yes | - |
| engine-release.yml | notes | contents: read, issues: read | yes | - |
| engine-release.yml | release | contents: write, issues: write, actions: write | yes | depends on run: cross-repo |
| engine-report.yml | report | contents: write, issues: write, pull-requests: read | yes | - |
| engine-review.yml | fetch | contents: read, issues: read, pull-requests: read | yes | depends on run: cross-repo |
| engine-review.yml | agent | contents: read | - | - |
| engine-review.yml | publish | contents: write, pull-requests: write, issues: write | yes | depends on run: cross-repo |
| engine-scan.yml | resolve | contents: read | - | - |
| engine-scan.yml | scan | contents: write, issues: write, actions: write, security-events: read | yes | depends on run: cross-repo |
| engine-sensors.yml | resolve | contents: read | - | - |
| engine-sensors.yml | sensors | contents: write, issues: write, actions: write, security-events: read | yes | - |
| engine-setup.yml | setup | contents: write, pull-requests: write, issues: write | yes | - |
| engine-spec.yml | plan | contents: read, issues: write | yes | - |
| engine-spec.yml | agent | contents: read | - | - |
| engine-spec.yml | publish | contents: write, pull-requests: write, issues: write | yes | - |
| engine-verify.yml | config | contents: read | - | - |
| engine-verify.yml | prepare | contents: read, pull-requests: read | yes | depends on run: cross-repo |
| engine-verify.yml | test | none | - | - |
| engine-verify.yml | report | contents: read, pull-requests: write, checks: write | yes | depends on run: cross-repo |
<!-- permissions-table:end -->

How to read it:
- Jobs named `agent` ask for `contents: read` at most (some also `issues: read`, `pull-requests: read`), or nothing. No `agent` job has a write permission.
- `id-token: write` and `attestations: write` appear only in the `publish`, `evidence` and Pages-deploy jobs, never in an agent job (CONTRACTS.md section 14).

## 5. Secrets, by mode

| Secret | Used by | Mode / purpose | Visible to agent jobs? |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | agent jobs | Model credential, if the client uses an Anthropic key | Yes. It is the one credential an agent job holds, and it is passed only to the model adapter (`actions/bundle-runner/runner.py`, adapter env allowlist). |
| `CLAUDE_CODE_OAUTH_TOKEN` | agent jobs | Optional; a Claude subscription token, described in the workflow as for personal testing | Yes, same as above |
| AWS credentials (`FACTORY_AWS_ROLE_ARN` in setup; `AWS_*` and `CLAUDE_CODE_USE_BEDROCK` pass to the adapter) | agent jobs | Model credential if the client uses Bedrock | Yes, adapter only |
| `FACTORY_APP_ID`, `FACTORY_APP_PRIVATE_KEY` | token-minting steps in trusted jobs | `client-app` mode only | No (checked by `test_identity_workflows.py`) |
| `FACTORY_CLIENT_TOKEN` | identity step in trusted jobs | `client-token` mode only | No (same test) |
| `JIRA_BASE_URL`, `JIRA_USER`, `JIRA_TOKEN` | only the steps that post to Jira | Optional Jira link | No |
| `FACTORY_SLACK_WEBHOOK` | the report job | Optional Slack post | No |
| `PENTEST_CREDENTIALS` | the pen-test job, in a restricted `pentest` environment | Optional authenticated pen test | Only the pen-test job |
| `FACTORY_SETUP_TOKEN` | `engine-setup.yml` (admin token for repo settings) | Optional, setup only; read the job before approving | No |

`github-token` mode needs none of the identity secrets. Secrets are never mapped into job `env`; they are read at the step that needs them (CONTRACTS.md section 10). The setup workflow no longer needs `FACTORY_APP_CLIENT_ID` or `FACTORY_APP_CLIENT_SECRET`; the dashboard sign-in they served was removed (ADR-041).

## 6. Data flows

| Flow | From | To | Notes |
|---|---|---|---|
| Source code, issue text and specs the agent reads | The client's runner | The **model endpoint the client chose** (Anthropic API with the client's key, or Bedrock with the client's role; Vertex and Foundry are named in TRUST-FIRST.md but the runner code has explicit support only for the Anthropic and Bedrock settings listed in section 5, so confirm for any other provider) | The only data flow out of the runner by design. |
| Results | The runner | The client's own repo (branch, PR, `factory-data`) | |
| Optional notifications | The report job | Slack webhook, Jira, if the client configures them | Off unless the secret is set. |
| Telemetry or "phone home" | | none | There is no endpoint of ours in the code. Verify with `grep -rn 'https\?://' factory-dev/engine --include=*.js --include=*.py --include=*.yml` and review the hits. |

**Egress lock where it applies** (`actions/egress-lock/`, CONTRACTS.md section 24): Linux runners, `iptables` OUTPUT policy DROP except loopback, established connections and the allowed IPs on 80/443; no DNS is opened (names are pinned in `/etc/hosts` first). Applied in:
- the agent jobs of `engine-build.yml` and `engine-fix.yml` (agent mode: the model host, the Actions service hosts, the package registries for the repo's stack, and `network.allow_extra` from `factory.yml`; GitHub itself is not allowed, so an agent cannot push what it read elsewhere; the lock step has no `continue-on-error`, so a failed lock fails the job);
- the pen-test job (authorized targets only).

Not locked: the other agent jobs (spec, review, qa, investigate), and the `migrate-ci` agent job, whose shell is an allowlist with `network: model-only` that has not been checked against the real CLI (build/ISSUES.md #70). In agent mode drops are logged and listed, not fatal, because agents probe.

## 7. The agent / publish split

Finding N1, CONTRACTS.md section 11, `factory-dev/engine/tests/test_agent_isolation.py`.

| Job | Holds | Runs agent code? |
|---|---|---|
| `agent` | Model credential; at most a read-only token; no App key, no client token, no Jira | Yes. Checks and the adapter run with an allowlisted environment: no `GITHUB_TOKEN`, no `ACTIONS_*` runtime tokens, no workflow secrets (`runner.py`, tests `test_check_does_not_see_secrets_or_model_keys`, `test_script_adapter_code_does_not_see_secrets`). |
| `publish` | The write token; `id-token` and `attestations` where it attests | Never. Fresh runner; takes the engine and the bundle's limits from the default branch before downloading anything; validates the artifact first (`verify_leg.py inspect`), applies the patch to a clean checkout, enforces the bundle limits (`deny_paths`, `never_edit`, max files and lines), then publishes. |
| `link`, `announce` | Small scoped tokens | No |

The agent's only output is a patch and a `result.json`, treated as untrusted input by `publish`.

## 8. Prompt-injection controls

| Control | What it does | Where | Test |
|---|---|---|---|
| Agent holds no write token | Injected instructions cannot push, merge, comment or change settings by themselves | section 7 | `test_agent_isolation.py` |
| Publish validates, does not trust | Output is checked against the bundle's limits and policy; `.github/workflows/**`, `.env*`, `*.pem`, `*.key` are in `deny_paths` for the dev bundle; company-wide `policies.never_edit` from `factory.yml` is added to every bundle's `deny_paths` and can only narrow | `actions/bundle-runner/runner.py` (`is_denied`, never-edit merge), `verify_leg.py`, `bundles/*/bundle.yml` | `test_bundle_runner.py` (`test_deny_path_violation`, `test_never_edit_is_added_to_deny_paths`) |
| Egress lock | An agent with an open shell cannot reach GitHub or arbitrary hosts | section 6 | `test_pentest.py` and `test_pentest_validate.py` mention the lock; no test of the build/fix agent-mode lock was found (gap, see THREAT-MODEL) |
| Command grammar | Only a comment whose first line starts with ASCII `/factory` and matches a fixed verb list with one validated argument is a command; free text is never read, never passed to a shell or a model; look-alike characters are refused; only people with write access can run one | `actions/command/grammar.js`, `command.js`, `actions/check-permission/` | `command.test.js`, `check_permission.test.js`, `test_command_workflow.py` |
| No untrusted text in `run:` | Event text (titles, bodies, comments) is passed through `env:` or inputs, never pasted into a script | all workflows | `test_command_workflow.py` (`test_no_untrusted_expression_in_any_run_or_script_block`, composite actions too) |
| Team-rules escaping | Learned rules come from people with write access, never from a model, are cut to one sentence, markdown/HTML/`@` escaped; when loaded into a prompt they sit in a delimited `<team-rules>` block that cannot be closed from inside, and the runner's own rules come after | `actions/learnings/learnings.js`, `learnings.py` | `learnings.test.js`, `test_learnings.py` (`test_a_rule_cannot_close_the_block_or_fake_a_message`, `test_a_hostile_rule_in_the_real_prompt_cannot_break_out`) |
| Human gates | Spec merge, PR merge and release approval are people. The factory never merges its own PRs today (the "pass on its own" merge job is not built, ISSUES #73) | CONTRACTS.md sections 22, 40 | |
| Hidden tests, slop guard | Hidden tests the agents never see; slop guard flags deleted or weakened tests | `actions/verify/` (CONTRACTS.md section 19), `bundles/*/checks/slop_guard.py` | `test_slop_guard.py` |

Not claimed: that a model can never be misled by hostile text in the code or issues it reads. The controls limit what a misled agent can do, they do not stop the misleading.

## 9. Audit trail (CONTRACTS.md sections 14, 31)

| Item | What it is | Check |
|---|---|---|
| Receipt | One JSON per bundle run that produced a PR: PR, parent and head commit, bundle and version, model, prompt and bundle hashes, checks, token counts, run link, controls claimed. On the `factory-data` branch of the client's repo | `schemas/`, `record_activity.test.js` |
| Activity log | `activity/YYYY-MM.jsonl`, one line per event, **hash-chained** (`hash` is the sha256 of the line's canonical JSON, `prev` the previous line's hash) | `record_activity.test.js`, `test_verify_pack.py` |
| Attestation | The publish job of build, fix and migrate attests the exact receipt bytes with `actions/attest-build-provenance` and the built-in token. It is `continue-on-error`: where a plan does not offer attestations the client gets receipts without them (ISSUES #67) | `gh attestation verify <file> --repo <owner>/<repo>` |
| Controls | Each receipt lists the controls it supports (SOC 2 CC8.1, ISO 27001 A.8.32, A.8.25, A.8.29, A.8.15, ITIL 4 change enablement), only when the receipt fields that prove them are filled (`schemas/controls.json`). A claim says the change record is complete; the PR shows who approved | `controls.js` tests in `record_activity.test.js` |
| Evidence pack | `engine-evidence.yml` zips receipts, activity lines, reports and per-control pages with a `manifest.json` of sha256 values; the zip is reproducible byte for byte and is attested | `test_evidence.py` |
| Offline verifier | `python3 factory-dev/engine/actions/evidence/verify_pack.py <zip>`: standard library only, no network; checks every file against the manifest, the hash chain line by line, and every control entry against the pack. It does not verify signatures itself; `--attestation` calls `gh attestation verify` if `gh` is installed, otherwise prints SKIPPED | `test_verify_pack.py` |

## 10. Stop the line (CONTRACTS.md section 36)

Set the repository or organisation variable `FACTORY_STOP` to any text. The first job of every engine workflow checks it and ends with a warning before any token is minted or any bundle runs; reconcile and sensors still read but write nothing. Clear the variable to resume. `test_stop_line.py` fails if an `engine-*.yml` lacks the guard. Dashboard Stop/Resume and the `/factory stop` command both need `variables-write`, so in `github-token` mode set the variable in the GitHub settings.

## 11. How a security team can check this

1. Read the workflows: `.github/workflows/engine-*.yml` and the `factory-*.yml` callers.
2. Re-run `python3 software-factory/pilot/tools/permissions_table.py` and diff against section 4.
3. Run the engine's own suite: `bash factory-dev/scripts/check.sh` (needs Python 3 with PyYAML and jsonschema, and Node; `actionlint` and `zizmor` run if installed).
4. Run the action list command in section 2.
5. Pilot with a non-production repo first ([PILOT-PLAN.md](PILOT-PLAN.md)).

## 12. Known limits and open items

From `build/ISSUES.md`. Items marked "to verify" have not been run against real GitHub; the answer decides what `github-token` mode can do.

| # | Item | Effect if it turns out wrong |
|---|---|---|
| 51 | Built-in token: `workflow_dispatch` starts a run, while PRs, tags and events made with it do not start other workflows | Intake, scan, build and release dispatches depend on it. PRs opened by the token will not start CI by themselves; the factory runs its own verify. |
| 52 | Built-in token cannot read Dependabot alerts (assumed) | Sensors and scan skip Dependabot alerts in `github-token` mode and keep code-scanning alerts. |
| 53 | Whether a ruleset can name GitHub Actions as bypass actor | Unattended merges need `client-app` or `client-token`. The merge job itself is not built (#73). |
| 54 | Tags created by the built-in token do not start tag-triggered workflows | Use `method: dispatch` for releases. |
| 55 | Whether the built-in token can manage Pages | Setup reports Pages as a manual step. |
| 56 | Built-in token probably cannot read team membership | Pen tests would need a client identity. |
| 57 | Private engine repo read through the Actions access setting | A private engine copy works only if that setting allows it. |
| 58-70 (T3) | `migrate-ci`: converter written fresh, untested on real client pipelines (#59); generated workflows not yet linted by `actionlint` and `zizmor` (#60); one unpinned action emitted until a person pins it (#61); some GitLab semantics approximated by design and listed as open questions (#62); real agent run not exercised (#63); workflow-file writes need a client identity, not yet run on GitHub (#68); limits listed in #70 | Mapping gaps appear as listed open questions, not silent drops. |
| 66 | Callers (`factory-*.yml`) must grant `id-token` and `attestations` to the build, fix, evidence and migrate jobs; `sync-engine` does not update callers | A client with an old caller file gets a workflow-startup failure. |
| 67 | Attestations may need a plan that offers them for private repos | Receipts without attestation; `verify_pack.py` still checks hashes and the chain. |
| 69 | `spec_approval` from the spec PR's reviews not run against real PRs | A 8.25 is not claimed when unsure, by design. |
| 72 | Ladder and learnings PRs need the "Allow GitHub Actions to create and approve pull requests" setting; collaborator permission lookup with the built-in token | Without it the step fails or no learnings are proposed. |
| 73 | Spot checks and the auto-merge job are not built | Nothing merges by itself today. |
| 81 | `client-token` mode uses one `FACTORY_CLIENT_TOKEN` for every job, read-only jobs included (no per-purpose tokens in code) | A leaked token has the widest job's reach. Mitigation is how the token is made: fine-grained, selected repos only, least permissions, expiry, dedicated account ([CLIENT-SETUP.md step 2](../docs/CLIENT-SETUP.md#2-choose-the-identity-usually-do-nothing)) |

Also: [ARCHITECTURE.md](../docs/ARCHITECTURE.md) sections 7 and 13 describe the identity modes and the security model for ADR-040 and ADR-041. The round-2 adversarial test pass in built-in-token mode (PLAN-ROUND4 T7) has not been re-run yet.
