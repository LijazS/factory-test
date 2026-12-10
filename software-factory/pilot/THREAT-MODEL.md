# Threat model

STRIDE per trust boundary, for the factory running in `github-token` mode unless a row says otherwise. Each threat names the control and the file or test that enforces it. **Gap** means no control or no test was found in the repo; **unverified** means the control exists but has not been run on real GitHub (see [SECURITY-REVIEW.md](SECURITY-REVIEW.md) section 12). Paths are relative to `factory-dev/engine/` unless they start with `.github/`. Architecture context: [TRUST-FIRST.md](../docs/TRUST-FIRST.md), [ARCHITECTURE.md](../docs/ARCHITECTURE.md) section 13 (written before ADR-040, so its App-token wording is out of date).

Boundaries:

| # | Boundary | Between |
|---|---|---|
| B1 | Untrusted text to agent | Issue, Jira, PR, code and comment text, and the agent that reads it |
| B2 | Agent to publisher | The `agent` job's artifact (patch, `result.json`), and the `publish` job that writes |
| B3 | Command comments | A person's `/factory` comment, and the workflows it can start |
| B4 | Identity and tokens | Workflows, and the token each job holds |
| B5 | Runner to model endpoint | Code and prompts leaving the runner |
| B6 | Evidence and records | Receipts, activity log, evidence pack, and the auditor who relies on them |
| B7 | Engine supply chain | The engine code and the actions it uses, and the client's repo |
| B8 | Dashboard and Pages | The published snapshot and the person's browser |

## B1 Untrusted text to agent

| STRIDE | Threat | Control | Enforced by |
|---|---|---|---|
| Tampering | Hostile text in an issue, comment or code tries to redirect the agent (prompt injection) | The agent cannot write: no write token, `deny_paths`, size limits, publisher validates, humans merge | `test_agent_isolation.py`; `actions/bundle-runner/runner.py`, `verify_leg.py`; `test_bundle_runner.py::test_deny_path_violation` |
| Tampering | Injection makes the agent edit CI, secrets or key files | `deny_paths` for `.github/workflows/**`, `**/.env*`, `**/*.pem`, `**/*.key` (dev bundle); company `policies.never_edit` added to every bundle | `bundles/dev/bundle.yml`; `test_bundle_runner.py::test_never_edit_is_added_to_deny_paths`. The `migrate-ci` bundle is allowed to write workflows by design; its output is checked again in publish (CONTRACTS.md section 39) |
| Tampering | Injection makes the agent weaken tests to pass | Slop guard flags test tampering; hidden tests the agent never sees; `test_proof` requires tests to fail without the fix | `bundles/*/checks/slop_guard.py`, `test_slop_guard.py`; CONTRACTS.md sections 19, 22 |
| Information disclosure | An agent with an open shell sends code to another host | Egress lock in build and fix agent jobs (model host, Actions hosts, stack registries, `allow_extra`; no DNS; GitHub not allowed); failed lock fails the job | `actions/egress-lock/`, `hosts.py`; **Gap:** no test of the agent-mode lock found. **Gap:** spec, review, qa, investigate and migrate-ci agent jobs have no lock (ISSUES #70 for migrate-ci) |
| Information disclosure | Agent reads runner secrets | Agent code gets an allowlisted environment: no `GITHUB_TOKEN`, no `ACTIONS_*`, no workflow secrets; only the model credential reaches the adapter | `runner.py` (`BASE_ENV`); `test_bundle_runner.py::test_check_does_not_see_secrets_or_model_keys`, `test_script_adapter_code_does_not_see_secrets` |
| Information disclosure | The agent itself can read the model credential and could print it into a patch or PR text | Accepted residual risk: the adapter needs it. Egress lock limits where it can go; the publisher shows the diff to a reviewer. **Gap:** no secret-scan of the agent's output was found in the engine; rely on the client's secret scanning | |
| Elevation | Learned team rules carry injected instructions | Rules only from people with write access, one sentence, escaped, in a block that cannot be closed from inside; runner rules come last | `actions/learnings/`; `learnings.test.js`, `test_learnings.py` |
| Denial of service | Huge or looping runs burn cost | `budgets.per_run_usd` turns a run over budget into `needs_human`; timeouts per bundle | CONTRACTS.md section 6; `runner.py` |
| Repudiation | Agent acts and nobody can say why | Receipt with model, prompt hash, bundle version, run link | section B6 |

Residual: a misled agent can still write a wrong or malicious-looking patch into a PR. The control is review and the checks, not prevention.

## B2 Agent to publisher

| STRIDE | Threat | Control | Enforced by |
|---|---|---|---|
| Tampering | A compromised agent job forges the artifact: a patch outside limits, a fake `result.json`, a different base commit, planted leg files | Publish runs on a fresh runner; takes the engine and bundle from the default branch before downloading; validates the artifact first; applies the patch to a clean checkout of the parent; re-runs the checks (migrate-ci re-runs the converter and checks, and ignores the artifact's named commit) | `test_agent_isolation.py` (publish layout and order tests); `test_leg_handoff.py`; `test_agent_artifact.py`; `test_migrate_workflow.py` |
| Elevation | Agent code runs in the job that holds the write token | Separate jobs; `agent` references no App key, token or Jira | `test_agent_isolation.py::test_agent_job_references_no_app_key_no_token_and_no_jira`, `test_publish_job_never_runs_agent_code` |
| Tampering | Agent edits the spec while "building", or changes slice status beyond `todo`/`done` | `verify_leg.py apply` rejects a change to `spec.md` and non-status changes to `slices.json` for build and fix | CONTRACTS.md section 22; `verify_report.test.js` and bundle tests (exact test not traced) |
| Repudiation | PR cannot be tied to a run | Run link, receipt and `## Proof` block on every factory PR | `proof.test.js`, `publish.test.js` |

## B3 Command comments

| STRIDE | Threat | Control | Enforced by |
|---|---|---|---|
| Spoofing | A person without write access issues a command | Permission check before anything runs; only write access or above | `actions/check-permission/`; `check_permission.test.js`; `test_command_workflow.py::test_engine_command_checks_permission_before_it_does_anything` |
| Tampering | Comment text injected into a script or a model prompt ("Comment and Control") | Only the first line, only `/factory <verb> [one validated arg]`; text is data, parsed not evaluated; look-alike characters refused; comment text is never given to a model; no untrusted expression in any `run:` | `actions/command/grammar.js`, `command.js`; `command.test.js`; `test_command_workflow.py` (several tests) |
| Elevation | A command that changes settings (`stop`, `resume-line`) is run by someone with write access only | These verbs need `variables-write`; in `github-token` mode they fail with the identity message and the variable is set in GitHub settings | `grammar.js` (`needs`), `test_command_workflow.py::test_verbs_that_write_variables_ask_the_identity_action_for_it` |
| Spoofing | A bot or other workflow comments `/factory` | Bot logins are validated; only the command callers listen to comments. Whether a comment by the built-in token starts the callers on GitHub is **unverified** (ISSUES #51) | `grammar.js` (`LOGIN`); `test_command_workflow.py::test_only_factory_command_listens_for_comments` |
| Denial of service | Comment flood starts many runs | **Gap:** no rate limit in the engine; concurrency groups exist per item in the workflows, not traced here for every verb | |

## B4 Identity and tokens

| STRIDE | Threat | Control | Enforced by |
|---|---|---|---|
| Elevation | A job holds more than it needs | Per-job `permissions:` blocks, least privilege; table in SECURITY-REVIEW.md section 4; re-runnable generator flags any job with no block | `.github/workflows/engine-*.yml`; `software-factory/pilot/tools/permissions_table.py` |
| Elevation | The built-in token is used where a client identity is needed, or the reverse | The identity action fails early with a clear message; `needs:` per job | `identity.test.js`; `test_identity_workflows.py::test_cross_repo_jobs_say_so`, `test_jobs_that_write_workflow_files_ask_for_them` |
| Information disclosure | Token or key printed in logs | `::add-mask::` before anything else is printed | `actions/identity/identity.js`; `identity.test.js` |
| Information disclosure | App key or client token reaches an untrusted job | Secrets read only where needed, never mapped to job `env`; agent jobs hold only the mode | `test_identity_workflows.py::test_no_untrusted_job_sees_an_app_key_or_the_client_token` |
| Spoofing | Someone else's comments are trusted as the factory's own | The factory's own comments are recognised by the bot login of the mode (`github-actions[bot]`, `<slug>[bot]`, or the token's user from `GET /user`) | `identity.js` (`FACTORY_BOT_LOGIN`) |
| Elevation | Long-lived credential stolen (client-token mode) | Client's choice: use a fine-grained token with an expiry; in `github-token` mode the token dies with the job. **Gap:** the engine does not check token scope or age | |
| Elevation | Agent merges or deploys itself | The factory never merges (ISSUES #73: merge job not built); production uses the client's environment reviewers | CONTRACTS.md sections 28, 40 |

## B5 Runner to model endpoint

| STRIDE | Threat | Control | Enforced by |
|---|---|---|---|
| Information disclosure | Code sent to a provider the client did not choose | Model and credential come from the client's own settings; no model endpoint of ours exists in the code; egress lock restricts agent jobs to the model host | `factory.yml` `models`; `actions/egress-lock/hosts.py` |
| Information disclosure | Provider retention or training on client code | Out of the factory's control. It is a term of the client's own contract with its provider | not enforceable here; state in the engagement |
| Spoofing | Calls to a look-alike endpoint | **Gap:** no pinning beyond DNS resolution before the lock; the lock pins the resolved IPs for the run | `egress-lock.sh` |

## B6 Evidence and records

| STRIDE | Threat | Control | Enforced by |
|---|---|---|---|
| Tampering | Activity log edited or lines removed after the fact | Hash chain: each line carries the hash of the line before | `record_activity.test.js`; `test_verify_pack.py::test_an_edited_activity_line_breaks_the_chain_even_with_a_fixed_manifest`, `test_a_removed_middle_line_breaks_the_chain` |
| Tampering | Evidence pack altered after export | `manifest.json` with sha256 and size per file; offline verifier; the zip is attested | `verify_pack.py`; `test_verify_pack.py::test_a_changed_file_fails_the_sha256_check`; `engine-evidence.yml` |
| Tampering | A person with write access to the `factory-data` branch rewrites history | The chain makes edits visible only if an earlier anchor is held outside. The verifier prints the anchor of a pack that starts mid-chain. **Gap:** nothing in the engine stores the latest hash outside the repo; recommend the client protects `factory-data` with a ruleset and keeps the attestation | `verify_pack.py` |
| Repudiation | A control is claimed that the change did not meet | A control is listed only when the receipt fields that prove it are filled; the verifier fails a claim with an empty evidence field | `controls.js`; `test_verify_pack.py::test_a_claim_with_an_empty_evidence_field_fails` |
| Repudiation | Attestation missing | The attest step is `continue-on-error`; without an attesting plan, receipts have no signature. **Unverified** on GitHub (ISSUES #67) | `engine-build.yml`, `engine-fix.yml`, `engine-migrate.yml`, `engine-evidence.yml` |
| Repudiation | "The factory did it" with no named human | PRs show reviewers; command actions are recorded by GitHub under the person; spec approval is read from reviews (`spec_approval`), **unverified** (ISSUES #69) | `spec_approval.js`; `spec_approval.test.js` |
| Information disclosure | Pack or receipts carry sensitive data | Receipts hold identifiers, hashes, counts and links, not source; findings live in private repos. **Gap:** no automated check that `detail` strings are free of secrets | CONTRACTS.md section 14 |

## B7 Engine supply chain

| STRIDE | Threat | Control | Enforced by |
|---|---|---|---|
| Tampering | A third-party action is replaced upstream | Every `uses:` in `engine-*.yml` is pinned to a commit SHA; only `actions/*` are used. `actions/cache` is the one exception the converter emits for migrated workflows (ISSUES #61) | `grep` in SECURITY-REVIEW.md section 2. **Gap:** no test that fails on an unpinned action in the engine workflows was found |
| Tampering | Workflow script injection | No event text in `run:`; `actionlint` and `zizmor` run in `check.sh` when installed | `test_command_workflow.py`; `factory-dev/scripts/check.sh`. They are optional there, so confirm they run in CI |
| Tampering | A bad engine release reaches clients | Clients upgrade by a reviewed change in their own repo, or by `sync-engine` (needs a client identity because it writes workflow files); a person can review the diff | `actions/sync-engine/`; `test_sync_engine.py`; RELEASE.md |
| Tampering | Generated CI (migrate-ci) contains an unsafe workflow | Checks: valid YAML, no inline secrets, permissions present, actions pinned, `actionlint` when installed (**not installed on the runner today**, ISSUES #60); a person reviews the PR | `migrate/verify.py`; `test_migrate_converter.py` |
| Elevation | Pen-test tooling that needs the Docker socket | The Strix adapter has it, so the lock there is best effort; the pen-test job is designed to survive a taken-over engine | CONTRACTS.md section 24, 25; opt-in feature |

## B8 Dashboard and Pages

| STRIDE | Threat | Control | Enforced by |
|---|---|---|---|
| Spoofing, Elevation | A token stolen from the browser | The dashboard holds no token and has no sign-in; every action is a GitHub link confirmed by the person on GitHub (ADR-041). The Content Security Policy is `connect-src 'self'` | `factory-dev/dashboard/tests/views.test.js` ("the dashboard source holds no token, sign-in or API call"); `software-factory/docs/DASHBOARD.md` section 9 |
| Information disclosure | Private findings or items published on public Pages | The snapshot holds only what the dashboard shows. Private Pages is a GitHub Enterprise Cloud feature the client must enable; **Gap:** no engine check that Pages is private when findings are present | TRUST-FIRST.md; ADR-027 |
| Tampering | Snapshot altered | It is rebuilt and deployed by a workflow with `pages: write`; the data is read-only in the browser | `.github/workflows/engine-pages.yml` |

## Summary of gaps

1. No test for the egress lock in build/fix agent mode; no lock on the spec, review, qa, investigate and migrate-ci agent jobs.
2. No rate limit on command comments.
3. No secret scan of agent output inside the engine (rely on the client's secret scanning and review).
4. No external anchor for the activity-log chain.
5. No test that fails on an unpinned action in the engine workflows.
6. Unverified on GitHub: ISSUES #51 to #57, #67, #68, #69, #72.
7. Round-2 adversarial testers not yet re-run in built-in-token mode (PLAN-ROUND4 T7 exit test).
