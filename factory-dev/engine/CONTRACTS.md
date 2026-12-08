# Engine contracts

The fixed interfaces between engine parts. Change a contract only with an ADR, and update every part that uses it in the same change. Design background: ARCHITECTURE.md §8, BUNDLES.md §1.

## 0. Phase 2 scope

App code lives in the factory repo itself (single repo, dogfood). `apps[].repos[].name` equal to the current repo means "this repo"; other repos need the GitHub App and arrive in Phase 3 (ADR-030).

## 1. Bundle folder

```
bundles/<name>/
├── bundle.yml        manifest, validated against schemas/bundle.schema.json
├── README.md         what it does, inputs, outputs, limits
├── prompt.md         prompt template (agent bundles); {{key}} is replaced with the JSON of input[key]
├── main.py           entry point (script bundles only)
├── agents/*.md       Claude Code subagents, copied to <workspace>/.claude/agents/
├── skills/<s>/SKILL.md  skills, copied to <workspace>/.claude/skills/<s>/
├── checks/<name>.py  deterministic checks named in bundle.yml `checks`
└── tests/<case>/     golden cases: input.json, expected.json (+ fake_result.json / files/ for agent bundles)
```

## 2. `bundle.yml` (minimum fields)

`name`, `version` (semver), `stage` (intake|spec|build|fix|verify|release|report), `description`,
`runtime` {`agent`: claude-code|script|fake, `model_role`, `max_turns`, `timeout_minutes`},
`prompt` (agent bundles), `agents` [], `skills` [],
`inputs` {`required` [], `optional` []}, `outputs` {`produces` []},
`permissions` {`repos`: none|factory|target, `can_edit` {`deny_paths` []}, `max_files_changed`, `max_lines_changed`},
`tools` {`shell`: none|allowlist|open, `shell_allow` [] (extra command prefixes), `network`}, `checks` [], `tests` [].

## 3. Resolution

`bundles.<stage>.use: core/<name>@<major>` in factory.yml, or the default `core/<stage-bundle>@1`.
1. `$OVERRIDES_PATH/<name>/bundle.yml` (client override) if its major version matches. `OVERRIDES_PATH` is a copy of the factory repo `bundles/` staged from the default branch next to the engine, before any PR-branch checkout; the workspace is never searched, and an empty `OVERRIDES_PATH` means no overrides (#47).
2. `<engine>/bundles/<name>/` (engine copy).
Anything else fails with a clear error.

## 4. Run directory and `input.json`

The runner creates `$RUNNER_TEMP/factory-run/<bundle>/` containing `input.json`, `prompt.md` (rendered), `out/`.

`input.json` = the object the workflow passes in, plus `stage` and `bundle` {name, version} added by the runner. Workflows always include:
`work_item` {`number`, `title`, `body`, `labels` [], `author`}, `config` (the full factory.yml as JSON), `run_url`.
Stage-specific keys are added by the stage workflow (for example `review_comments`). Build and fix stages add `app` (the app object from config), `repo` (the repo object, with build/test/lint commands), `spec_dir` and `slices` (build), `mode` (`build` or `revise`).

## 5. Runtime adapters

`engine/runtime/<agent>/run.sh`, called with env:
`BUNDLE_DIR`, `WORKSPACE`, `INPUT_JSON`, `OUTPUT_DIR`, `PROMPT_FILE`, `MAX_TURNS`, `TIMEOUT_MINUTES`, `MODEL` (may be empty).
The adapter must leave `$OUTPUT_DIR/result.json`. Exit code is informational; the runner decides from the result.
- `claude-code`: Claude Code headless (`claude -p`), with max turns and a wall-clock timeout. Needs a model credential in env (ANTHROPIC_API_KEY, or Bedrock via OIDC). The runner passes `ALLOWED_TOOLS` (one rule per line) and the adapter adds one `--allowedTools` per rule, because headless mode denies every tool not allowed up front. The list is file tools (Read, Edit, Write, Glob, Grep, Task, Skill) always; `Bash(<prefix>:*)` rules only when `tools.shell` is `allowlist`: read-only git and shell (`git status|diff|log|show`, `ls`, `cat`, `head`, `tail`, `wc`, `grep`), the repo's build/test/lint command strings from `input.repo` (whole, and each part of an `a && b` line) and the bundle's `tools.shell_allow`. `tools.shell: open` adds plain `Bash` (any command): only dev, bugfix and sec-fix use it, and their agent jobs run behind the egress lock (§24, agent mode: model endpoint, the stack's package registries, GitHub, `network.allow_extra`; drops are listed in the run summary and never fail the run). `shell: none` gets no Bash. Without `ALLOWED_TOOLS` the adapter passes no flag.
- `script`: runs `python3 "$BUNDLE_DIR/main.py"` (deterministic bundles such as intake).
- `fake`: copies `$FACTORY_FAKE_RESULT` to the output and, if `$FACTORY_FAKE_FILES` is a folder, copies it into the workspace. For tests and dry runs only.

## 6. `result.json` (validated against schemas/result.schema.json)

Required: `status` (success|needs_human|failed), `summary` (string).
Optional: `next` (next stage value, e.g. `spec-review`), `outputs` (object; bundle-specific, e.g. `{"spec_dir": "specs/0042-coupons"}`),
`labels` (array of label names to add, e.g. `tier:1`, `app:shop`), `questions` (array of strings for a human),
`changes` [{repo, branch, pr}], `findings` [{fingerprint, severity, title, evidence}], `checks` [{name, passed, detail, summary?}] (`summary`: the last stdout line of the check that starts with `PROOF: `, without the prefix, max 300 characters; set by the runner, §22),
`metrics` {input_tokens, output_tokens, cost_usd, duration_s}. The claude-code adapter fills `metrics` from the CLI's JSON; the runner turns a run over `budgets.per_run_usd` into `needs_human`.

If the adapter leaves no result, an invalid result, or a check fails, the runner writes `status: needs_human` with the reason, keeping the bundle's summary when there is one.

## 7. `bundle-runner` action

Inputs: `bundle` (e.g. `core/spec@1`), `input-json` (path), `engine-path` (default: this engine folder), `workspace` (default `$GITHUB_WORKSPACE`), `model` (optional).
Outputs: `result_path`, `status`, `next_stage`, `summary`.
Input keys `runtime` and `model` (non-empty strings) override `runtime.agent` and the `model` input, so a workflow can pick them from `factory.yml` (`models.<role>`, §13).
Environment: the adapter and the checks get an allowlisted environment, not the runner's own: `PATH`, `HOME`, `LANG`/`LC_*`, `TMPDIR` and a few toolchain and proxy variables; the check variables below (checks only); the model credentials (`ANTHROPIC_API_KEY`, `AWS_*`, `CLAUDE_CODE_USE_BEDROCK`) for the `claude-code` adapter only, never for checks; and the names a bundle lists in `runtime.env` (never `GITHUB_*`, `ACTIONS_*`, `GH_TOKEN`, `FACTORY_APP_*`, `JIRA_*`). `GITHUB_TOKEN`, runtime tokens and workflow secrets never reach agent-controlled code. Workflows run the runner from the staged engine copy (`$RUNNER_TEMP/engine`, copied from the default branch before the agent runs), not from the workspace. The agent job holds no write token (§11); the runner's own limits are checked again by the publish job.
Steps: resolve → validate bundle.yml and required inputs → prepare run dir and render prompt (with a footer giving the absolute `OUTPUT_DIR` and the `result.json` contract) → copy agents/skills into `<workspace>/.claude/` → run adapter → validate result → run checks (each `checks/<name>.py` gets env `WORKSPACE`, `OUTPUT_DIR`, `RESULT_PATH`, `INPUT_JSON`; non-zero exit fails it) → enforce `permissions.can_edit.deny_paths` and size limits on the workspace diff → write final result.

### 7.1 Agent job and publish job (spec, review, qa, investigate)

These stages run Claude Code in an `agent` job: no write permission, no App write token, no `JIRA_*`, `persist-credentials: false`. A job that holds tokens and Jira secrets (`plan`, before the agent, runs no agent code) builds the input and uploads it as a one-day artifact; the agent job downloads it. `review` has no `plan` job: its agent job mints a contents/pull-requests READ App token before the agent step (the pull request may be in another repo) and accepts that residual. The agent job uploads only `result.json` and its declared files (spec: `files/specs/<NNNN>-<slug>/`; qa: `files/<app>/<repo>/`), collected by `actions/agent-artifact/agent_artifact.py collect`.
The `publish` job (fresh runner, engine from the default branch staged to `$RUNNER_TEMP/engine`) treats the artifact as untrusted: `agent_artifact.py verify` accepts only regular files, safe names and the size limits, validates `result.json` against the schema, re-checks `spec_dir`, `deny_paths`, `policies.never_edit` and file limits (spec) and re-runs the bundle's checks (the agent's own `checks` list is dropped). Anything wrong becomes `needs_human`. Only then are write tokens minted. No output of the agent job is used. Re-run all jobs, not "re-run failed jobs": artifact names carry the run attempt.
The claude-code adapter (section 5) runs with `--settings runtime/claude-code/settings.json` (all hooks off), `--strict-mcp-config` and no `.mcp.json`; the runner deletes `<workspace>/.claude` and `<workspace>/.mcp.json` before it copies the bundle's agents and skills (script bundles excepted), and `publish` never commits a root `.mcp.json`.

## 8. `publish` action

Inputs: `result` (path), `kind` (`spec-pr`), `issue`, `token`, `base` (default: repo default branch), `draft` (true|false), `repo` (`owner/name`; default the repo the workflow runs in), `workspace` (folder to read changes from; default the workflow workspace).
`spec-pr`: reads `outputs.spec_dir` from the result; commits every file under that folder from the workspace to branch `spec/<issue>-<slug>` through the Git data API (no git push, no `gh`); opens a PR "Spec: <work item title> (#<issue>)" or updates the existing open one for that branch. Idempotent.
Outputs: `pr_number`, `pr_url`, `branch`.

### 8.1 `code-pr` (Phase 2)

Same inputs, plus optional `branch-prefix` (default `factory`; `qa` for the holdout repo), plus env `PARENT_SHA` (the workspace HEAD the bundle started from; required) and optional `SLUG`.
Collects every file the bundle changed in the workspace (`git status --porcelain`, including untracked and deleted files; never `.claude/`), creates blobs and a tree on top of `PARENT_SHA`, a commit, and moves branch `factory/<issue>-<slug>` to it: create when missing, fast-forward when it exists (no force; a non-fast-forward fails clearly). Slug: `SLUG`, else `outputs.slug`, else from the title.
PR: title `<type>: <title> (#<issue>)`; body = `outputs.pr_body` (the bundle's "What changed / How it was tested / Slices covered") + summary + `Part of #<issue>`. Open PR for the branch is updated, never duplicated. Draft per `draft`.
In another repo (`repo` differs from the current one) the title and body name the work item in full (`owner/factory#12`), because a bare `#12` would point at that repo's own issue 12.
Outputs as above.

## 9. `check-permission` action

Input: `actor`, `token`. Passes only when the actor has admin, maintain or write on the repo; otherwise fails the job with a clear message.

---

# Phase 3 contracts (multi-repo, App, reconciler)

## 10. Tokens (ADR-031)

Every engine job that writes (intake, spec, the `announce`, `publish` and `link` jobs of build and fix) gets a token from the client's own App with `actions/create-github-app-token`, scoped to the repos and permissions that job needs (`repositories:` + `permission-*` inputs). Secrets have fixed names `FACTORY_APP_ID` and `FACTORY_APP_PRIVATE_KEY` (callers pass `secrets: inherit`). When `FACTORY_APP_ID` is empty the job falls back to `GITHUB_TOKEN`, which only reaches the factory repo (Phase 2 behaviour, ADR-030); a target outside the factory repo then ends `needs_human` with reason "GitHub App not installed". Reusable workflows declare both secrets as optional and never map them into job `env`: a job-level `HAS_APP: ${{ secrets.FACTORY_APP_ID != '' }}` says whether the App is configured, the id and private key are passed only in the token step's `with:`, and `JIRA_*` only on the steps that post to Jira. A job that runs agent code (`agent` in build and fix) never names `FACTORY_APP_PRIVATE_KEY` or `JIRA_*` at all. The token step runs `if: env.HAS_APP == 'true'` and a `Pick the token` step outputs `token` (App token, else `github.token`), which every later step uses. App tokens are scoped to the factory repo plus the job's target repos, in the factory repo's owner, with only the `permission-*` the job needs (`contents`, `pull-requests`, `issues` for spec and the build/fix `publish` job; `issues` for `announce`; `contents: read` for the build/fix `fetch` job; `issues`, `actions` for intake; `pull-requests`, `issues` for link). Permissions and events: `factory-dev/github-app/permissions.md`.

## 11. Multi-repo build

- `resolve` job loads the config, picks the app (status meta `app`, else `app:` label, else the only app) and outputs `targets`: a JSON list of the app's repos (`name`, `stack`/`build`/`test`/`lint`, `index`), `multi` (more than one target) and `stop` (a reason the legs report). A revise has one target, the factory repo.
- **Agent and publish are separate jobs (finding N1).** Agent-written code (the adapter, `repo_commands`, `repro_check`) runs as the same user, with sudo, as anything else in its job, so it could overwrite the staged engine, plant leg files or read runner memory. Each leg therefore runs as two matrix jobs (`fail-fast: false`), plus two small trusted ones:
  - `announce`: sets the working stage (`building` or `fixing`) with an `issues: write` token. No agent code.
  - `fetch` (only when the app has repos other than the factory repo): one leg per such repo; mints a `contents: read` token for that repo, checks it out and uploads it as a tar (`factory-target-<attempt>-<index>`). This keeps the App private key out of the agent job.
  - `agent`: `permissions` read only (`contents`, `issues`, `pull-requests`), no App token, no `JIRA_*`, no App key; the only secret it names is `ANTHROPIC_API_KEY` (plus `FACTORY_APP_ID`, a plain id for `HAS_APP`). It checks out the repo (a foreign repo comes from the `fetch` tar into `targets/<owner>/<name>`, with the spec copied to its `.factory-spec/`, never published and kept out of `.claude/`, which the runner wipes), runs `dev`/`bugfix`/`sec-fix` with input `repo` set and writes `PARENT_SHA` (the workspace HEAD). `export_leg.py` then packs exactly three files into artifact `factory-agent-<attempt>-<index>`: `leg.json` (index, whether the leg prepared and proceeded, stop reason, parent sha, title, type, slug, spec dir, bundle name/version/runtime/model), `result.json` and `changes.patch` (`git diff --binary --no-renames` of the workspace against `PARENT_SHA`, untracked files included, never `.claude/` or `.mcp.json`). A debugging artifact of the run folder is also uploaded; no job reads it.
  - `publish`: a fresh runner. It stages the engine and overrides from the default branch, re-checks `requested_by`, mints the App token and downloads the artifact, which is **untrusted input**. `verify_leg.py inspect` validates `leg.json` (sizes, `index`, 40-hex `parent_sha`, slug, spec dir, type, title, bundle fields; a stop may only name stage `spec-review` or the working stage) and `result.json` (against `result.schema.json`; an invalid or patch-less success becomes `needs_human`). For a success it checks out a clean copy of the target (default branch tip, or the pull request branch for a revise), then `verify_leg.py apply` requires `PARENT_SHA` to be an ancestor of that tip, checks it out, runs `git apply --index --binary` (refuses `.git/`, paths outside the tree, writes through symlinks, empty or over 30 MB patches) and enforces the bundle's `deny_paths`, `max_files_changed`, `max_lines_changed` and `policies.never_edit` with the runner's own code. The bundle comes from the config and the engine, never from the artifact. A violation or a patch that does not apply turns the result into `needs_human`. Then `publish.js` opens the `code-pr` from that clean checkout (§8.1), and the leg file `pr-<index>.json`, the receipt (§14) and the statuses are written. A leg that stopped before the agent ran is reported here; an agent job with no usable artifact is reported as a crash and fails the leg.
  - Spec slices may carry `repo: <owner/name>`; the leg builds only the slices for its repo (slices without `repo` belong to the only repo of the app, else to the first repo; the `agent` leg filters `slices` before the bundle runs, and the bundle prompt repeats the rule). A leg with no slices exits `success` with no PR. Legs 1..n of the agent job use their own concurrency group; leg 0 shares `factory-item-<issue>`. Fix legs: every repo gets a leg; a bugfix run that finds the bug is not in its repo returns `outputs.not_in_repo: true` and opens no PR.
  - Residual risks: the agent job still holds the model key, a read-only `GITHUB_TOKEN` (factory repo contents, issues, pull requests) and, for a foreign repo, the checkout it works in; a compromised agent can forge `result.json` (a made-up passing check list) and the legs of one run can overwrite each other's artifact names, so the human review at gate 2 and CI remain the proof that code is good. What it can no longer do is publish, read the App key or Jira token, or change what the publish job runs.
- `link` job (after the `publish` matrix; it reads only what `publish` leaves): collects `pr-<index>.json` from every leg (artifact `factory-pr-<run_attempt>-<index>`, uploaded by `publish`): `{repo, pr_number, pr_url, branch, spec_dir, summary}` for a PR, or `{repo, blocked: true}` for a leg that stopped and already reported why (no file when there was nothing to build). `actions/publish/link-siblings.js` writes status meta `prs: ["owner/repo#n", ...]` (build mode only), edits each PR body's `<!-- factory:siblings -->…<!-- /factory:siblings -->` block with links to the others (appended when missing), and sets the final status: `code-review` when every leg is fine, the working stage plus `stage:needs-human` when some legs stopped but others opened PRs, and no change when only stopped legs exist.
- **Draft until all green:** with more than one PR, every PR is opened as draft. The reconciler marks them ready only when every sibling has all check runs completed with success/neutral/skipped. Shadow mode never marks ready.

## 12. `reconcile` (engine-reconcile.yml, every 10 minutes + `workflow_dispatch` "Refresh")

Stage names are the labels in `labels.json` (`code-review` is "reviewing", `released` is "done"). Issues carrying `stage:needs-human` or `stage:blocked` are skipped: a person owns them.
For each open issue with a `stage:` label in building, code-review, deploying:
1. Read Bot status meta. `prs` entries are `owner/repo#n` or bare numbers (factory repo).
2. Any PR closed without merge → `stage:needs-human` overlay, reason "PR closed without merge".
3. Draft set (open PRs, at least one draft; a lone draft counts, since live mode only opens drafts for multi-repo items) all green (§11) and `policies.mode` ≠ shadow → mark each ready; stage `code-review`.
4. All PRs merged → stage `deploying`, meta `merged_shas: {"owner/repo": sha}`. If the app has no `version_url`, go straight to `released` and close the issue as completed.
5. In `deploying` with `apps[].version_url`: GET it (5 s timeout, no auth); the body (text or JSON field `version`/`sha`/`commit`) contains every merged sha's first 7 chars → stage `released`, close the issue.
6. **Stuck:** no status-comment update for longer than `schedules.stuck_hours` (default 24) in an active stage (intake, spec-drafting, building, fixing) → needs-human, reason "No progress for N hours".
Each transition goes through `set-status` (one status comment, labels), and appends an activity record (§14). Reconcile never runs bundles and never changes code. Paused mode: reconcile still reads but makes no changes.

## 13. `review` bundle (engine-review.yml)

Runs on factory PRs (`pull_request` opened/synchronize on head branches `factory/*`; dispatchable with `pr`). Uses runtime from `models.review` (`{runtime, model}`, passed to the runner as input keys `runtime` and `model`); the template config example says it should be a different vendor than the builder (only the `claude-code` adapter exists yet). Inputs: `repo`, `pr`, `diff_path`, `spec_dir`. Output `result.json` with `outputs.verdict` (`approve` | `comment` | `request_changes`), `outputs.review_body`, `outputs.findings` ([{path, line, severity, message}]). `publish` kind `review` (inputs `pr`, optional `repo`; outputs `review_id`, `verdict`, `needs_human`) posts one PR review as **COMMENT** (the factory never approves its own work; humans approve), with findings as inline comments where the line is in the diff. A `request_changes` verdict adds `stage:needs-human` only when a finding has severity `high`.

## 14. Receipts and activity log (`record-activity` action)

Branch `factory-data` in the factory repo (orphan, created on first write via the Git data API). Files:
- `activity/YYYY-MM.jsonl`: one line per event `{ts, issue, event, stage_from, stage_to, actor, run_url, detail}`.
- `receipts/<issue>/<run_id>.json`: one per bundle run that produced a PR: `{issue, repo, pr, bundle, bundle_version, runtime, model, cost_usd, duration_s, checks: [{name, passed}], parent_sha, head_sha, run_url, created_at}`.
Writes retry 3 times on a ref conflict (re-read, re-append). The dashboard reads these files (§15).

## 15. Dashboard v1 (gates)

Writes go straight to the GitHub REST API with the signed-in user's token; the dashboard never triggers a write the user can't do themselves. Actions: new request (create issue from the feature/bug form), generate/regenerate spec (comment `/factory spec`), spec comment, spec edit (contents API on the spec branch), approve spec PR (review APPROVE), merge spec PR, revise (comment `/factory revise <text>` on the code PR), approve/merge app PRs, Refresh (dispatch `factory-reconcile.yml`). Runs tab: workflow runs for `factory-*.yml`. Activity tab: reads `factory-data`. Every write asks for confirmation and shows the API error text on failure.

---

# Phase 4 contracts (security loop, holdout tests)

## 16. Runners (ADR-033)

Jobs read their runner label from `runners.<lane>` in factory.yml (`verify`, `pentest`, `build`), default `ubuntu-latest`. A self-hosted `factory-verify` runner is optional; `factory-dev/template/runners/README.md` explains CodeBuild-hosted and ARC setups. Scanner binaries are installed per run with pinned versions (from `factory-dev/engine/bundles/vuln-scan/tools.json`), so hosted runners work.

## 17. `vuln-scan` bundle (script) and `engine-scan.yml`

- Trigger: schedule (`schedules.vuln_scan`, default nightly), `workflow_dispatch` (app, repo), and after an item reaches `released` (reconcile dispatches it for the changed repos).
- One job per repo (matrix). Steps: install tools → run each enabled scanner (`bundles.vuln-scan.scanners`, default `[semgrep, osv-scanner, gitleaks, trivy-config]`) writing SARIF into `OUTPUT_DIR/sarif/` → import open Dependabot and code-scanning alerts via API into the same normalised form (skipped when the token lacks access) → `main.py` normalises and merges.
- Normalised finding: `{fingerprint, tool, rule_id, severity (critical|high|medium|low), title, repo, path, line, package, installed_version, fixed_version, cve, message, first_seen, last_seen}`. Fingerprint = sha256 of `tool|rule_id|repo|path|normalised location` (for SCA: `package@installed_version` instead of path+line), first 16 hex chars. Gitleaks secret values are never stored: message and snippet are redacted.
- The model is not used in Phase 4 (triage arrives later); severities come from the scanner unchanged, except that gitleaks findings are always at least `high` (a live secret is urgent). Findings under `bundles.vuln-scan.exclude_paths` (default `**/tests/fixtures/**`, `**/test/fixtures/**`) or a glob in the repo's `.factory/scan-ignore` are dropped; onboard's gitleaks check applies the same rules.
- `result.json` outputs: `findings` (current list for the repo), `sarif_path` (merged).
- Then `findings-sync` (a step in engine-scan, script in the bundle): reads `factory-data/findings/index.json`, merges this repo's findings, and:
  - new fingerprint with severity ≥ `bundles.vuln-scan.file_min_severity` (default high) → open a `type:vuln` issue (title `[vuln] <title> in <repo>`, body with evidence, hidden meta `{fingerprint, repo}`), add `app:` label; issue number stored in the index;
  - known fingerprint → update `last_seen`;
  - fingerprint in the index for this repo but not in this scan → mark `fixed_at`, comment "No longer reported by <tool>", close the issue as completed (stage `released`) if open;
  - SCA findings for the same package in one repo share one issue (group key `repo|package`).
- Index format: `{version: 1, updated_at, findings: {<fingerprint>: {...finding, status: open|fixed, issue, fixed_at}}}`. Writes via the record-activity Git data API helper with the same retry rule.
- Implementation (Phase 4 part A): the normalised finding also carries `group` (`repo|package` for SCA, else the fingerprint). `engine-scan` takes `repo` as a comma-separated list limited to repos named in factory.yml. A scanner that fails leaves `<tool>.failed`, and findings of a tool that did not run in a scan are never marked fixed. Imported alerts use the tool names `dependabot` and `code-scanning`; their fingerprint has an empty installed version when the API gives none. The issue meta is `{fingerprint, fingerprints, repo}` (`fingerprint` is the group's most severe finding). Issues opened by the sync start intake: `engine-scan` dispatches the caller's `intake_workflow` (default `factory-intake.yml`) for each created issue, since issues opened by bots do not trigger it (not in paused mode). Reconcile dispatches `factory-scan.yml` with the item's repos when it sets `released` (not in paused mode or dry runs). Details: `bundles/vuln-scan/README.md`.

## 18. `sec-fix` bundle

Agent bundle, stage `fix`, like `bugfix`. Input adds `finding` (normalised finding). For SCA: upgrade to `fixed_version` (lowest fixing version; a major bump → `needs_human` "major upgrade needs a spec"). For SAST/secrets: patch the code; secrets are removed and the PR body tells the owner to rotate. Check `rescan_check.py`: re-runs the scanner that produced the finding on the workspace and passes only when the fingerprint is gone and the repo's test command passes. `engine-fix` picks the bundle by type: `bug` → `bugfix`, `vuln`/`pentest` → `sec-fix`.

## 19. Holdout tests and `verify`

- `verify.holdout_repo` in factory.yml (optional; `owner/name`). Folder layout there: `<app>/<repo-name>/` with a `run.sh` that receives `APP_DIR` (checkout of the PR head) and exits non-zero on failure.
- `engine-verify.yml`: on factory PRs (same trigger as review); three jobs: `prepare` (App read tokens, checks out the PR head and the holdout repo, packs them into a one-day artifact, runs no PR code), `test` (`permissions: {}`, no secrets or tokens; runs `run.sh` **inside a container**, see below) and `report` (fresh token, engine code staged outside the workspace); job outputs carry state words only; reports a check run `factory/verify` (success/failure, summary lists failing test names only, not test bodies). No holdout repo → check run `neutral` "no hidden tests".
- **Sandbox for the pull request code (security review N4).** The `test` job never runs `run.sh` on the runner. Its step does `docker pull <image>` (network still open), then `docker run --rm --network none --read-only --tmpfs /tmp --user 65534:65534 --cap-drop ALL --security-opt no-new-privileges` with limits on pids, memory and cpus, the app checkout mounted **read-only** at `/app` (`APP_DIR=/app`) and **only** `<app>/<repo>` of the holdout tree mounted read-only at `/holdout`, running `bash /holdout/run.sh`. The exit code is the one `docker run` returns, read by the workflow step itself (a docker failure, 125, writes no code, which the report treats as "did not run"); the step, not the container, writes `verify-out/exit_code` and the capped `verify.log`, and only those two files are uploaded. So the code under test cannot overwrite the result, use `sudo`, reach the network or see the other holdout folders. Image: `verify.images.<stack>` in factory.yml (stack of the repo; pin a digest), else `node:22-slim` for stack `node` and `python:3.12-slim` for any other. The tests run with no network, so `run.sh` must work offline: the image has to hold the test dependencies and `bash`. A **self-hosted runner that is reused between jobs is not supported** for verify (leftovers carry over; use GitHub-hosted, CodeBuild or ARC, which are ephemeral; template/runners/README.md).
- `qa` bundle (agent, stage verify): input spec_dir + app + repo; writes starter hidden tests into `OUTPUT_DIR/holdout/<app>/<repo>/`; publish `code-pr` to the holdout repo (branch `qa/<issue>-<slug>`). Dispatched by `/factory qa` on a merged spec. Runs in a job with no app-repo write token.

## 20. Dashboard v2 part 1

App · Security: findings from `factory-data/findings/index.json` (filter by severity, status, tool, repo; link to issue; SBOM placeholder that says "coming with Trivy image scans"). App · QA: latest `factory/verify` check per open factory PR, link to holdout repo. Reachability and triage columns show "—" until triage exists.

---

# Phase 4b contracts (sensors, proof)

## 21. Sensors (`engine-sensors.yml`, ADR-034)

No webhooks and no server: one scheduled workflow polls what the App can already read. Caller cron: hourly. Each sensor is opt-in per app with `apps[].sensors: [alerts, failed-runs]` (default: none; the template turns on `alerts`). Paused mode: read and log only.
- **alerts:** for each repo of the app, read open Dependabot alerts and code-scanning alerts (REST), normalise them with `vuln-scan/import_alerts.py` + `main.py`, and hand them to the existing `vuln-scan/sync.js` (same fingerprints, same index, same one-issue-per-finding/package rule). 403/404 → log "App lacks permission for <kind>" once and skip. New issues get `source:sensor`.
- **failed-runs:** for each repo, list workflow runs on the default branch completed in the last 2 hours (`status=failure`); ignore the factory's own `factory-*`/`engine-*` workflows. One open `type:bug` issue per `repo + workflow file` (hidden meta `{sensor: "failed-runs", repo, workflow, run_id, head_sha}`): new failure → open issue (title `[ci] <workflow> failing on <branch> in <repo>`, body: run link, failing job names, head commit); existing open issue → comment with the new run link only when `head_sha` changed; a later successful run of that workflow → comment "Passing again in <run>" once and close as completed when the issue is still in `intake` or `fixing` with no factory PR, else leave it. A close keeps the issue's stage (it never sets `released`), drops the needs-human overlay and appends "Closed by the sensor: ..." to the status text, so an earlier needs-human explanation stays. An open issue whose workflow file is gone (contents API 404) gets "Workflow removed" and is closed as not planned (same rule; otherwise it is only marked `workflow_removed` in its meta).
- Every opened issue goes through intake as usual. Intake treats `source:sensor` issues as already complete (skips the missing-fields check) and dispatches fix when the app's `autonomy.mode` is `open-prs` or higher and policies mode isn't paused; in `watch` mode it stops at `intake` with a status message "Waiting for a person to start (watch mode)".
- Without the App only the factory repo is polled.
- **Trust in issue bodies.** The hidden meta (`<!-- factory:meta {...} -->`) in an issue body is read (fingerprint, findings, `jira_key`, sensor data) only when the issue was opened by a Bot (`user.type === 'Bot'`: the sensors, scans, pen-test sync and Jira intake all open issues as the App or `github-actions`). `set-status`'s `trustedBodyMeta(issue)` is the shared helper; `engine-fix` stops with needs_human "finding metadata not trusted" otherwise, and the pen-test rerun, the vuln-scan sync, the sensors and the Jira lookup ignore the meta of an issue a person wrote.
- **Intake allowlist.** The intake bundle's result is filtered by `actions/set-status/intake_filter.js` before `set-status` sees it: `type` may be feature, bug or chore (vuln and pentest only when the issue already carries that label and a Bot opened it), labels are `app:<configured app>` and `tier:0-2` (`source:*` only under the same Bot-and-already-carried rule), no `stage:*` label or overlay ever, and `next` must be the stage that belongs to the allowed type. Anything else is dropped with a warning, and a disallowed type or stage leaves the item at `intake` with `stage:needs-human`.

## 22. Proof bundle

Every code PR the factory opens carries a `## Proof` section (between `<!-- factory:proof -->` markers, rewritten on each publish) built from `result.json` by `publish`: for each check in the result: name, passed/failed and its one-line summary (checks print a final line `PROOF: <summary>`; the runner stores it as `checks[].summary`); for bugfix: the repro test name failing before and passing after; for sec-fix: tool, fingerprint, "reported before, gone after"; tests command and outcome; links to the run and the receipt. The link job and engine-review/verify append their results to the same block via `link-siblings`-style body edits: review verdict, `factory/verify` conclusion.
Details: each check prints one `PROOF: <summary>` line (repo_commands: build/test/lint commands and outcome; repro_check: repro test file(s) fail without the fix and pass with it; rescan_check: tool, fingerprint, reported before and gone after, tests; slop-guard: its blocking and warning counts; spec_lint, holdout_check, review_lint: what was validated). The block is a `## Proof` heading, "n of m checks passed.", one list line per check (`` `name`: **passed**|**FAILED**. summary ``), then `Run:` and `Receipt:` lines (`receipts/<issue>/<run_id>.json` on `factory-data`). `actions/publish/proof.js` builds it and also holds `appendProofLine(body, key, line)`: the extra lines are `- <!-- proof:<key> -->text`, one per key (`review` from `publish` kind `review`, `verify` from `actions/verify/report.js`), and a rerun replaces its line. A new publish rewrites the whole block, so lines for an older head disappear until review and verify run again. Body writes re-read and retry up to 3 times, because review and verify can finish together. The review and verify jobs need `pull-requests: write` for this; a failed write only warns.
After a leg publishes, it calls `record-activity` (event `pr-opened`, `continue-on-error`) with the receipt of §14 built from its `result.json` and the runner's `input.json` (`bundle` holds name, version, runtime and model), under the same run id the proof block prints. With several legs in one run the receipt file is shared and the last leg wins.
The build and fix `link` job reads `checks_passed` and `checks_total` from each leg file (`pr-<index>.json`) and writes `proof` for the first pull request.
The work item status comment gets `proof: {pr: "owner/repo#n", checks_passed: n, checks_total: n}` in meta; the dashboard work-item page shows the proof block from the PR body (safe markdown) and a pass count chip on the board card.

---

# Phase 5 contracts (pen-test sandbox)

## 23. Authorization (ADR-035)

File `security/pentest-authorization.md` in the factory repo: YAML front matter, then free text.
```yaml
owner: <name or team>
approved_by: <optional; if present it must equal pentest.approved_by in factory.yml>
targets: [https://staging.example.com, https://api.staging.example.com]   # base URLs
window: {start: 2026-12-10T00:00:00Z, end: 2026-12-24T00:00:00Z}
techniques: [recon, injection, auth, access-control, ssrf, xss]          # allowed classes
forbidden: [dos, data-destruction, persistence, social-engineering]       # always added
emergency_contact: <email or phone>
```
`check-authorization` (Python, pure + thin API shell) passes only when: the file parses; now is inside the window; every target is https (or http on a private address), and its host is in `pentest.scope.hosts` from factory.yml; the last commit touching the file on the default branch came from a merged PR with an APPROVED review from a member of the team named in **`pentest.approved_by` of factory.yml** (team membership via API; the PR author's own approval doesn't count). The team and the scope hosts come only from factory.yml, never from the file being approved: `pentest.approved_by` (an `org/slug`, in the schema) is required for a pen test to run, and the file's own `approved_by` may be absent or must equal it, else the check refuses. The template CODEOWNERS makes `/security/` and `/factory.yml` owned by `@OWNER/security`, so changing the team or the scope needs that team's review too (needs "Require review from Code Owners" on the default branch; see the template README). Without the App token (team read), it fails closed. Output: the validated authorization JSON. Template file in `factory-dev/template/security/pentest-authorization.md`.

## 24. Egress lock

Action `egress-lock` (bash, Linux runners only): resolves the authorized target hosts plus `pentest.scope.allow_extra` (e.g. the model endpoint `api.anthropic.com`) to IPs, pins the answers in `/etc/hosts` (lines marked `# factory-egress`, removed by `egress-report`), then with `sudo iptables` sets OUTPUT policy DROP except loopback, established and those IPs on 80/443. **No DNS is allowed** (port 53 is never opened, also not to an allowed address), so DNS cannot be used as a tunnel; names the run did not pin cannot resolve, and an attempt counts as a drop. Engine containers need `--network host` to see the pins (the PentAGI adapter also drops all capabilities; the Strix adapter mounts the Docker socket because Strix needs it for its sandbox, which is root on the runner, so **for Strix the lock is best effort**: see §25, the pentest job is built to survive a taken-over engine); adds a LOG rule with prefix `factory-egress-drop:` before the final DROP. A `egress-report` step after the run reads the kernel log for that prefix into `egress-drops.log` (artifact). Any drop → the run's report says "out-of-scope traffic attempted" and the run ends `needs_human`. `egress-report` also writes the count alone to `egress-drops.count`; it is uploaded and the sync job (§25) fails the run when it is not 0 or cannot be read. Self-hosted ephemeral runners should also enforce this at the network layer (runner README).

**Agent mode.** The agent jobs of `engine-build` and `engine-fix` (bundles with `tools.shell: open`) run `egress-lock` with `agent-input-file` (the bundle input JSON) instead of an authorization: hosts = `api.anthropic.com` (plus `models.host` when `models.provider` is bedrock or vertex), the Actions service hosts, `registries_for(repo.stack)` in `hosts.py` (node, python, java, go, rust, ruby, dotnet; an unknown stack gets all) and `network.allow_extra` from factory.yml. A host that does not resolve is skipped with a warning; drops are logged and listed by `egress-report` in the run summary but never fail the run (agents probe). GitHub (`github.com`, `api.github.com`) is not allowed: an agent with any command could push what it read to another account; checkout is before the lock and the publish job pushes. The lock step has no `continue-on-error`: if the lock cannot be set the job fails, so an open-shell agent never runs unlocked.

## 25. `pentest` bundle and `engine-pentest.yml`

- Trigger: `workflow_dispatch` only (inputs: `mode` = full | targeted | rerun, `finding` fingerprint for rerun, `engine` override: `default`, `pentagi` or `strix`). Dashboard Start = dispatch; Stop = cancel the run. No schedule by default (`schedules.pentest` documented, caller cron commented out).
- Job order: `authorize` (check-authorization; fail = stop, comment on a tracking issue if any; reads the stored PoC of a rerun) → `pentest` (stage the engine to `$RUNNER_TEMP/engine`, install engine, egress-lock, run bundle from the staged copy, egress-report, upload) → `sync` (fresh runner, validate, write). All three jobs run in the GitHub environment `pentest` (default branch only; template README) and check out the default branch explicitly, never `github.ref`.
- **Trust model (security review N3).** The engine container has `--network host` (Strix also the Docker socket; PentAGI, the default, drops all capabilities and mounts none), so a prompt-injected engine can become root on the `pentest` runner, flush the lock, and rewrite anything on disk, including the workspace copies of `sync.js` or the `egress-report` action and anything the job holds. So: (a) the Docker socket is mounted only for Strix, which needs it (documented in the adapter; the lock is best effort there); PentAGI mounts none and drops all capabilities; (b) the engine is copied to `$RUNNER_TEMP/engine` before the lock and nothing after the lock runs from the workspace (runner.py, the bundle and `egress-report.sh` come from that copy; a test pins it); (c) the `pentest` job holds **no App key and no write token** (`permissions: contents: read`); the App key is used only in `authorize` (read token) and in `sync`, after validation. In the packaged copy too, the `pentest` job never references the key: it takes the engine from the `engine-fetch` job's artifact (§34); (d) `sync` runs on a fresh runner with the default branch's code, downloads the artifact `pentest-scan-<run>-<attempt>` (`scan.json`, `result.json`, `egress-drops.count`), and runs `bundles/pentest/validate.py` before any write: size and shape limits; every finding rebuilt from known fields only; scope filter re-applied with `main.py`'s own functions against the authorization from the `authorize` job (not from the artifact) and the PoC-or-drop rule; redaction applied again; the fingerprint recomputed (a mismatch is rejected); `mode`, `repo`, `finding`, time and the rerun target taken from the workflow, `tools_ok` kept only for a clean rerun of the one finding asked for. Egress drops > 0 or an unreadable count, a violation, a rejected finding or a bundle that did not report success → the valid findings are still synced, then the run fails as `needs_human`. The reason text carries counts only, nothing copied from the artifact. Residual: a taken-over engine can still forge a plausible in-scope finding, or a clean rerun for the finding the person asked about; both stay behind the usual intake and human gates.
- Bundle `pentest` (stage verify, runtime script calling an engine adapter): `engines/<name>/run.sh` gets `TARGETS_JSON`, `TECHNIQUES_JSON`, `OUTPUT_DIR`, `MODEL`; writes `OUTPUT_DIR/engine-report.json` in the engine's format and logs to `OUTPUT_DIR/logs/`. Adapters: `pentagi` (the default, ADR-039), `strix` (optional), `fake` (tests); pinned container images come from `engines.json` (not runnable on the build machine). The engine is `engine` input, else `pentest.engine` in `factory.yml`, else `pentagi` (`engine-pentest.yml`, `main.py` and the schema default agree; a test pins it). `main.py` normalises to findings `{fingerprint, title, severity, vuln_class, target, endpoint, method, poc: {kind: http|script, request|script}, evidence, repo_guess}`; fingerprint = sha256(`pentest|vuln_class|host|method|path-template`)[:16]. Findings without a PoC are dropped (or kept as `unconfirmed` low when `bundles.pentest.keep_unconfirmed` is true). Any finding whose target host isn't authorized is dropped and logged as an engine scope violation (run → needs_human).
- Sync reuses vuln-scan's `sync.js` rules with `type:pentest` issues (labels `type:pentest`, `source:sensor`), PoC stored in the issue body (requests are redacted of `Authorization`/`Cookie` header values) and as `factory-data/pentest/<fingerprint>/poc.json`; dispatches intake. Pentest findings are never auto-closed by a later full run that misses them (engines are not deterministic); only a `rerun` that fails to exploit closes them.
- Artifacts: `logs/` (all commands and HTTP traffic), `egress-drops.log`, `engine-report.json`, retained 30 days.

- Implementation (Phase 5 part A): `check-authorization` reads the file at the commit that last changed it, finds the merged PR of that commit, and needs an APPROVED review on the PR's final commit (later change requests cancel it) from a member of `approved_by`; the author is excluded. A template placeholder (`REPLACE...`) is refused. `egress-lock` uses its own chain `FACTORY_EGRESS` (jumped to from `OUTPUT` and `DOCKER-USER`, ending in LOG and DROP) instead of changing the `OUTPUT` policy, allows traffic to docker bridges, drops IPv6 except loopback, and by default also allows an explicit list of the GitHub Actions service hosts (`allow-runner-control`: `pipelines`, `results-receiver`, `broker` and `vstoken` `.actions.githubusercontent.com`; **not** `github.com` or `api.github.com`, which are an exfiltration path and not needed between lock and unlock). Results and logs still reach GitHub: step logs stream over the Actions service hosts, and `upload-artifact` and the sync run after `egress-report` has removed the lock; `egress-report` counts drops from the LOG rule's packet counter, writes `egress-drops.log` and removes the lock. The host list is `actions/egress-lock/hosts.py`. In `engine-pentest.yml` the App private key is passed only to the `create-github-app-token` steps (`with:`), never in job `env`, and only in the `authorize` and `sync` jobs: the job that runs the engine has none. Because the lock leaves no way to reach a registry or PyPI, the workflow installs the engine image and Python packages **before** the lock (order in `pentest`: stage engine, install, egress-lock, run bundle, egress-report). A run with any egress drop or a `needs_human` bundle still syncs its valid findings (in the `sync` job), then fails. The sync is vuln-scan's `sync.js` with a `kind` option (label `type:pentest`, index `factory-data/pentest/index.json`, default `file_min_severity` low); a full or targeted run has no `tools_ok`, so it never closes; a rerun passes `checked: [fingerprint]` so it can only fix that finding. Engine report formats are assumed and documented in `bundles/pentest/README.md`; engine image pins are placeholders that the adapters refuse until verified.

## 26. PoC → regression test, and rerun after deploy

- `sec-fix` with a `type:pentest` finding: the prompt turns the PoC into an automated test in the repo (HTTP-level test against the app run locally, or a unit test of the vulnerable handler); check `poc_check.py` (like `repro_check`) requires the new test to fail without the fix and pass with it. The agent returns `outputs.poc_test {test_files, command}`; the test must not name the live target host. `rescan_check` skips a `pentest` finding (no local scanner), so `poc_check` is the proof (`PROOF: PoC test <files> for finding <fingerprint> fails without the fix ... and passes with it`). `engine-fix` builds the finding for a `type:pentest` issue from the issue's hidden meta `fingerprint` and `pentest/<fingerprint>/poc.json` on `factory-data` (raw; missing PoC → needs_human "PoC not found"); it fixes in the finding's `repo_guess` when that is a repo of the app, else the app's first repo.
- After the fix reaches `released`, reconcile dispatches `factory-pentest.yml` with inputs `mode=rerun` and `finding=<fingerprint>` (read from the issue's hidden meta; authorization still required; skipped in paused and dry-run mode; a failed dispatch is logged and never blocks the item). `actions/reconcile/pentest-rerun.js` holds the shared pure helpers: `rerunInputs(labels, body)` and `rerunOutcome(found)` → `{close, reopen, stage, labels, reason, proof_line}` for the pentest sync to apply with `set-status`. Rerun result: not exploitable → close the issue completed with the proof line "PoC re-run against staging: not exploitable"; still exploitable → reopen, `stage:needs-human`, reason "PoC still works after deploy".

## 27. Dashboard v2 part 2

Pen test page: authorization status (parsed file: owner, targets, window, valid now? — validation result from the last run's artifact or a client-side parse with a "server-side check runs at start" note), Start (mode + engine pick, confirm dialog naming the targets), Stop (cancel the in-progress run), recent pentest runs with status and links to artifacts, findings list (`type:pentest` issues).

---

# Phase 6 contracts (release, ops, reporting) — ADR-036

## 28. Release (gate 3)

- `apps[].release` (optional): `{method: tag | dispatch, repo: owner/name (default first repo), workflow: <file> (dispatch), ref: <branch> (default default branch), environment: production}`. Without it, reconcile keeps today's behaviour (staging seen → `released`).
- With it, reconcile moves staging-verified items to `ready-to-release` instead of `released`.
- `engine-release.yml` (dispatch with `app`, optional `issues` list; dashboard "Release" button): job `notes` builds release notes from the `ready-to-release` items of that app (title, type, PR links, proof chip counts) with the `release` script bundle (no model by default; `bundles.release.summarise: true` adds an agent summary). Job `release` uses GitHub environment `apps[].release.environment` (default `production`) — the environment's required reviewers are gate 3, configured by the client. It then creates tag `release-YYYYMMDD-HHMM` on the app repo (method tag) or dispatches the client's deploy workflow with inputs `{version, notes_url}` (method dispatch); writes `factory-data/releases/<app>/<version>.json` `{version, items, prs, notes, approved_by, created_at, run_url}`; moves the items to `released`, closes them, records activity.

## 29. Ops

- `ops.runbooks` in factory.yml: `[{name, description, repo, workflow, inputs: {k: v}, environment: production-ops}]`. `engine-ops.yml` (dispatch with `runbook`, `reason`, `issue`): validates the runbook name exists, waits on the environment (approval), dispatches the client workflow with the configured inputs only (no free-form inputs), comments on the issue, records activity. Nothing else can run commands in production.
- `investigate` bundle (agent, read-only): triggered by `/factory investigate` on an issue or by label `incident`; inputs: issue text, recent releases from factory-data, recent merged factory PRs, failed runs. Writes an analysis comment with evidence and up to 3 suggested runbooks from `ops.runbooks` (names only). Never runs them.
- Argo CD / Grafana / PagerDuty / Sentry sync and drills are deferred (ISSUES); Sentry and PagerDuty can already open issues that sensors/intake pick up.

- Implementation (Phase 6 part A): reconcile sends a verified item to `ready-to-release` (open, no scan) when `apps[].release` is set. `engine-release.yml` job `notes` (no environment) runs `actions/release/release.js collect` and the script bundle `release`, uploads the plan; job `release` (environment from the config) then runs `recheck` (items moved meanwhile are dropped), `perform` (lightweight tag via the Git data API, or dispatch with inputs `version` and `notes_url`) and `finish` (record `releases/<app>/<version>.json` plus one `released` activity line per item in one factory-data commit, `approved_by` from the run approvals API, items to `released` and closed, then the scan and pen-test reruns reconcile would have started). `bundles.release.summarise` only adds a note that the summary agent is not built. Callers: `factory-release.yml` (dispatch: `app`, `issues`). `engine-ops.yml` runs `actions/runbook` (pure `validateRunbook`) in job `plan`, then job `run` waits on the runbook environment; `issue` is optional (no comment or activity without it). Callers: `factory-ops.yml` (dispatch: `runbook`, `reason`, `issue`). `investigate`: `engine-investigate.yml`, caller `factory-investigate.yml` (`/factory investigate`, label `incident`, dispatch); the check `investigate_lint` rejects names not in `ops.runbooks` and more than 3.

## 30. Weekly report

- `report` script bundle + `engine-report.yml` (weekly cron in caller, plus dispatch): reads issues/PRs with factory labels and `factory-data` (receipts, activity, findings) for the past 7 days; writes `factory-data/reports/<YYYY>-W<ww>.json` with the PLAN success metrics: spec acceptance, factory PR merge rate, rework rate (human-changed lines on factory PRs after the factory's last commit / factory lines), reverts within 30 days (merged PRs reverted by title `Revert "…"`), median time to fix high/critical vuln, slop-guard hits per 1,000 lines (from proof lines), cost per merged item (receipts), counts per stage. Each metric has `value`, `numerator`, `denominator` and `note` when it can't be computed.
- Posts a summary comment on the pinned issue titled `Factory weekly report` (created once) and, if secret `FACTORY_SLACK_WEBHOOK` is set, the same text to Slack.

## 31. Evidence export

`engine-evidence.yml` (dispatch with `from`, `to`): collects activity lines, receipts, releases, findings indexes, pentest authorizations (file history with PR + approvers), and reports in the range into `evidence-<from>-<to>.zip` with a `manifest.json` (file list + sha256) as a 90-day artifact. Read-only token.

## 32. Jira intake

- Client Jira Automation sends `repository_dispatch` `event_type: jira-issue` with `client_payload: {key, summary, description, type, app, url}` to the factory repo. `engine-jira.yml` creates (or finds by meta `jira_key`) a GitHub issue with the matching template sections and `source:jira` label, then dispatches intake.
- Status back: when secrets `JIRA_BASE_URL`, `JIRA_USER`, `JIRA_TOKEN` exist, `set-status` posts a Jira comment on stage changes for issues whose meta has `jira_key` (one comment per stage change; failures warn only).

## 33. Dashboard v3

- App · Deployments: `ready-to-release` items per app with a Release button (dispatch engine-release), pending environment approvals for release/ops runs (approve/reject via the pending_deployments API, with confirm), past releases from `factory-data/releases`, runbooks list with Run (dispatch engine-ops with reason; confirm).
- Home: latest weekly report metrics (from `factory-data/reports`), with numerator/denominator on hover/title.
- Activity: date filter and export as JSON lines download (client-side Blob, no server).

---

# Phase 7 contracts (package, setup, stop the line) — ADR-037

## 34. Packaging and release

- `factory-dev/scripts/package.py <version> <org> <outdir>`: builds `outdir/factory-engine/` (engine actions, bundles, schemas, runtime, labels, `.github/workflows/<name>.yml` from root `engine-*.yml` with the prefix dropped, every `./factory-dev/engine/actions/<name>` rewritten to `<org>/factory-engine/actions/<name>@v<major>`, every `./factory-dev/engine` path and `ENGINE_PATH` default rewritten to the checked-out engine path, dashboard files, github-app files, `VERSION`) and `outdir/factory-template/` (template folder, callers rewritten from `acme/factory-engine` to `<org>/factory-engine` and `@v1` to `@v<major>`). Deterministic; refuses a dirty tree unless `--allow-dirty`; a self-check fails if any `factory-dev/` path or `acme/` reference remains in output. **Engine fetch (ADR-039).** In every packaged engine job that reads engine files, `package.py` makes sure the engine is in `.factory-engine` before the first step that needs it. Two kinds of job:
  - *Trusted jobs* get three steps inserted: `Check for the App` (id `engine-app`; step env `HAS_APP: ${{ secrets.FACTORY_APP_ID != '' }}`, writes `has_app` to the step output), `Create the engine read token` (id `engine-token`; only when `has_app` is `true`; `actions/create-github-app-token` with `owner: <org>`, `repositories: factory-engine`, `permission-contents: read` and nothing else; the key is in `with:` only, never in env) and `Fetch the engine files` (`actions/checkout` of `<org>/factory-engine` at `v<major>`, `token: ${{ steps.engine-token.outputs.token || github.token }}`, `persist-credentials: false`).
  - *Untrusted jobs* (jobs that run an agent or other untrusted code: named `agent`, `pentest` or `test`, constant `UNTRUSTED_JOBS`) get **no token step and never reference the App key** (security finding N1). The workflow gets one extra job `engine-fetch` (`permissions: {}`, `if: vars.FACTORY_STOP == ''` so it is skipped when the line is stopped, same GitHub environment as the untrusted jobs when they all use one, e.g. `pentest`): it does the three steps above into `engine-src`, packs it (`tar --exclude=.git`, keeps file modes) and uploads artifact `factory-engine-<run_attempt>` (one day). Each untrusted job gets `engine-fetch` added to its `needs:` and, instead of a checkout, steps `Download the engine files` and `Unpack the engine files` (tar into `.factory-engine`). Existing jobs keep their own `needs` and `if`.
  - Result: a private engine copy works when the App is installed on it (no new permission: `contents` is already held and the token is cut down to read on that one repo); with no App, or a public engine, the default token is used.
  - `engine-review.yml` follows the same rule in the dev workflow: its `fetch` job mints the read-only token, checks out the pull request head and hands it over as artifact `factory-review-input-<run_attempt>` (one tarball: the checkout plus `pr.diff` and `review-input.json`); the `agent` job unpacks it, deletes the pull request's `.claude`, `.mcp.json` and `bundles/review`, and references no App key or token (ISSUES #49).
  - `test_package.py` pins this: the token step comes before the fetch, is read-only and scoped to the engine repo, no step puts the key in env, no untrusted job contains `create-github-app-token` or the key, untrusted jobs download the artifact, and `engine-fetch` has `permissions: {}` and the stop guard.
- `.github/workflows/release-engine.yml`: on tag `v*.*.*`: run check.sh, package, write `CHANGELOG` section into release notes, upload `factory-engine.tar.gz`, `factory-template.tar.gz`, `dashboard.tar.gz`, `github-app.tar.gz` and `SHA256SUMS`, create the GitHub release with artifact attestations (`actions/attest-build-provenance`); pushing to the `factory-engine`/`factory-template` repos uses a deploy key secret and is skipped when missing.
- `sync-engine` (template workflow, weekly + dispatch): compares the client mirror's `VERSION` with the latest release of the upstream engine (input `upstream`), downloads and verifies the tarball against `SHA256SUMS` (same release, so it only catches a damaged download) and against the release's build attestation over the REST API (`GET /repos/{o}/{r}/attestations/sha256:{digest}`, digest computed from the downloaded file; the provenance must name the upstream repo, workflow `.github/workflows/release-engine.yml` and `refs/tags/<tag>`; a missing or unreachable attestation fails closed unless the input `allow_unattested` is true, a non-matching one always fails; the Sigstore signature itself is not checked, use `gh attestation verify` for that), and opens a PR in the mirror with the new files and the release notes (token: a short-lived App token for the mirror repo with `contents`, `pull_requests` and `workflows` write, ADR-038; the secret `ENGINE_SYNC_TOKEN` with the same permissions is the fallback); PR body flags "Permission changes" and "Breaking" sections.
- `e2e.yml` (nightly + before release): skeleton that runs only when `E2E_*` secrets exist; documents the steps (create repo from template in a test org, setup, one feature + one CVE). Skipped otherwise.
- `CHANGELOG.md` at repo root with the section headings from RELEASE.md §3.

## 35. `factory-setup` (template workflow, dispatch; modes `apply` | `check`)

Creates/updates labels from labels.json; creates `factory-data` branch if missing; enables Pages (workflow build type); sets branch protection/ruleset on the default branch requiring CODEOWNERS review for `specs/**` (best effort, reports what it couldn't set); checks secrets presence (names only); writes a draft `factory.yml` PR when none exists by listing the org repos the App can see (name, language → stack, presence of test scripts) — never commits to main directly. `check` mode only reports. Output: a job summary table "item / status / how to fix".

Implementation (Phase 7 part B): `engine-setup.yml` (inputs `mode`, `config`, `engine_ref`) runs `actions/setup/setup.js` (I/O) with pure plans in `actions/setup/plan.js`. Items and statuses: `ok`, `changed`, `missing` (needs a person or apply mode), `warn` (best effort failed, with how to fix), `failed` (job fails). ADR-039: a second Pages item `dashboard-domain` (pure `planDashboardDomain` in `plan.js`) is `warn` when the dashboard address is a `*.github.io` host (read from the Pages site, or the default address after Pages was just enabled), with fix text recommending a custom domain (recommended, not required; ISSUES #45), `ok` for any other host, and absent when the address is unknown (Pages not enabled in check mode, or unreadable). Artifact `setup-report` holds `setup-report.json` `{version, mode, repo, generated_at, run_url, done, counts, items: [{id, title, status, detail, fix, url?}]}`. The App has `pages: write` but never `administration` (ADR-038). Pages is enabled with a token minted in its own step (`PAGES_TOKEN`; `pages` read in check mode); if the org owner has not approved the permission yet that step fails softly and Pages ends as `warn`. The ruleset (`factory-specs`: pull request with code-owner review on the default branch, zero required approvals, so only paths with a CODEOWNERS entry wait) uses the optional secret `FACTORY_SETUP_TOKEN` (Administration write) and otherwise ends as `warn`, a manual step. Secret presence comes from `HAS_<NAME>` env booleans for the names in `plan.js` `SECRETS` (the workflow must declare each; a test checks it). The draft `factory.yml` is a draft PR from branch `setup/factory-yml`, one app per repo the App can see (not archived, not the factory, engine or template repos), `policies.mode: shadow`.

## 36. Stop the line

Repo or org variable `FACTORY_STOP` (any non-empty value) halts the factory: every engine workflow's first job checks `vars.FACTORY_STOP` and exits with a notice, before any token is minted or bundle runs; reconcile and sensors still read but make no changes (like paused). Dashboard shows a red banner when the factory repo variable is set (readable via `GET /repos/{o}/{r}/actions/variables/FACTORY_STOP`, admin only; otherwise the banner is hidden) and a Stop/Resume button that sets/deletes it (confirm).

Implementation (Phase 7 part B): each engine workflow except reconcile and sensors has a `stopped` job (`if: vars.FACTORY_STOP != ''`, a `::warning::` plus a line in the job summary, so a stopped run does not look green) and `if: vars.FACTORY_STOP == ''` on its first job; later jobs `needs` that job, so they are skipped too. Reconcile and sensors pass the variable to their script (`FACTORY_STOP` env; reconcile action input `stop`), which then behaves like paused mode. `tests/test_stop_line.py` fails for any `engine-*.yml` whose first job lacks the guard.

## 37. Onboard

`onboard` script bundle (dispatch with `repo`): readiness report for one repo: detects stack, test command presence and whether tests pass in CI history (last default-branch runs), secrets-scan with gitleaks (findings → blocks start), branch protection, CODEOWNERS; writes `factory-data/onboarding/<app>.json` and a job summary. No model.

Implementation (Phase 7 part B): `engine-onboard.yml` (inputs `repo` (required, must be in factory.yml), `config`) installs and runs gitleaks with the vuln-scan tooling, `bundles/onboard/onboard.js gather` reads GitHub into `facts.json`, `bundles/onboard/main.py` builds the report, `onboard.js write` merges it into `onboarding/<app>.json` (`{version, app, updated_at, repos: {owner/name: report}}`) and fails the run when the report status is `blocked`. Report status: `ready`, `attention` (warn or unknown checks) or `blocked` (gitleaks findings). Details: `bundles/onboard/README.md`.

## 38. Dashboard v4 (sign-in and settings)

- Sign-in helper `factory-dev/github-app/auth-helper/` (Cloudflare Worker + AWS Lambda handler sharing one pure module): GitHub App user-to-server OAuth code exchange; accepts only POST from the configured dashboard origin; stores nothing; returns the user token to the page; client secret from the platform's secret store. Tests for origin checks and error paths.
- Dashboard: "Sign in with GitHub" when `config.json` has `auth_helper_url` and `client_id` (state + PKCE-style check in sessionStorage); token paste stays as fallback.
- Setup page: checklist from the last `factory-setup` run summary (artifact `setup-report.json`) with links.
- Settings: shows `factory.yml` (read-only render) and an "Edit via PR" editor that commits to a branch `config/<date>` and opens a PR (never to main).
- Engine page: current `VERSION` in the engine mirror vs latest release; link to the open sync-engine PR.

## 38. Trust, activity and missed work (reconcile, set-status)

- **Who is trusted.** Status comments and issue meta are believed only from the factory's own login: `FACTORY_BOT_LOGIN` (`<app-slug>[bot]`, exported after each App token step) or, when unset (GITHUB_TOKEN fallback), `github-actions[bot]`. `set-status` `isFactoryBot`/`isTrustedStatus` is the shared check. The read-only resolve jobs of build and fix hold no App token and read the repository variable `FACTORY_BOT_LOGIN`; set it to `<app-slug>[bot]` when the App is used.
- **Activity.** `set-status` records one `stage-changed` line on `factory-data` per stage change (best effort, a failure only warns); a caller that records its own line passes `activity: false` (release). Needs contents write on the factory repo; reconcile mints a separate token for it (`activity` input defaults to `true`).
- **Missed work.** Reconcile starts `factory-intake.yml` once for an open issue with no `stage:*` label, opened by a person through an issue form (`### ` sections), older than 15 minutes, with no factory status comment or intake marker; and starts `factory-build.yml` once for an item at `spec-review` whose spec PR (`meta.spec_pr`) merged more than 15 minutes ago (`meta.build_dispatched` marks it). Neither runs while stopped or paused.
- **needs_human.** A build/fix leg that ends needs_human posts a fixed first line (`Needs a person: <reason>. Next: ...`), the agent summary quoted below, the last 15 lines of a failed check, and a link to the run's `factory-agent-*` artifact (kept 7 days) when the agent left a patch. The status table shows `State | needs a person` while the overlay is set.
