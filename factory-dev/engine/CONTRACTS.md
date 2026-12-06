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
`tools` {`shell`, `network`}, `checks` [], `tests` [].

## 3. Resolution

`bundles.<stage>.use: core/<name>@<major>` in factory.yml, or the default `core/<stage-bundle>@1`.
1. `<workspace>/bundles/<name>/bundle.yml` (client override) if its major version matches.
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
- `claude-code`: Claude Code headless (`claude -p`), with max turns and a wall-clock timeout. Needs a model credential in env (ANTHROPIC_API_KEY, or Bedrock via OIDC).
- `script`: runs `python3 "$BUNDLE_DIR/main.py"` (deterministic bundles such as intake).
- `fake`: copies `$FACTORY_FAKE_RESULT` to the output and, if `$FACTORY_FAKE_FILES` is a folder, copies it into the workspace. For tests and dry runs only.

## 6. `result.json` (validated against schemas/result.schema.json)

Required: `status` (success|needs_human|failed), `summary` (string).
Optional: `next` (next stage value, e.g. `spec-review`), `outputs` (object; bundle-specific, e.g. `{"spec_dir": "specs/0042-coupons"}`),
`labels` (array of label names to add, e.g. `tier:1`, `app:shop`), `questions` (array of strings for a human),
`changes` [{repo, branch, pr}], `findings` [{fingerprint, severity, title, evidence}], `checks` [{name, passed, detail}],
`metrics` {input_tokens, output_tokens, cost_usd, duration_s}. The claude-code adapter fills `metrics` from the CLI's JSON; the runner turns a run over `budgets.per_run_usd` into `needs_human`.

If the adapter leaves no result, an invalid result, or a check fails, the runner writes `status: needs_human` with the reason, keeping the bundle's summary when there is one.

## 7. `bundle-runner` action

Inputs: `bundle` (e.g. `core/spec@1`), `input-json` (path), `engine-path` (default: this engine folder), `workspace` (default `$GITHUB_WORKSPACE`), `model` (optional).
Outputs: `result_path`, `status`, `next_stage`, `summary`.
Steps: resolve → validate bundle.yml and required inputs → prepare run dir and render prompt (with a footer giving the absolute `OUTPUT_DIR` and the `result.json` contract) → copy agents/skills into `<workspace>/.claude/` → run adapter → validate result → run checks (each `checks/<name>.py` gets env `WORKSPACE`, `OUTPUT_DIR`, `RESULT_PATH`, `INPUT_JSON`; non-zero exit fails it) → enforce `permissions.can_edit.deny_paths` and size limits on the workspace diff → write final result.

## 8. `publish` action

Inputs: `result` (path), `kind` (`spec-pr`), `issue`, `token`, `base` (default: repo default branch), `draft` (true|false).
`spec-pr`: reads `outputs.spec_dir` from the result; commits every file under that folder from the workspace to branch `spec/<issue>-<slug>` through the Git data API (no git push, no `gh`); opens a PR "Spec: <work item title> (#<issue>)" or updates the existing open one for that branch. Idempotent.
Outputs: `pr_number`, `pr_url`, `branch`.

### 8.1 `code-pr` (Phase 2)

Same inputs, plus env `PARENT_SHA` (the workspace HEAD the bundle started from; required) and optional `SLUG`.
Collects every file the bundle changed in the workspace (`git status --porcelain`, including untracked and deleted files; never `.claude/`), creates blobs and a tree on top of `PARENT_SHA`, a commit, and moves branch `factory/<issue>-<slug>` to it: create when missing, fast-forward when it exists (no force; a non-fast-forward fails clearly). Slug: `SLUG`, else `outputs.slug`, else from the title.
PR: title `<type>: <title> (#<issue>)`; body = `outputs.pr_body` (the bundle's "What changed / How it was tested / Slices covered") + summary + `Part of #<issue>`. Open PR for the branch is updated, never duplicated. Draft per `draft`.
Outputs as above.

## 9. `check-permission` action

Input: `actor`, `token`. Passes only when the actor has admin, maintain or write on the repo; otherwise fails the job with a clear message.
