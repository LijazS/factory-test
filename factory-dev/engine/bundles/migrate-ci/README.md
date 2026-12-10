# migrate-ci

Migrates a repo's GitLab CI pipeline (`.gitlab-ci.yml` plus `include: local:` files) to GitHub Actions. Agent bundle (`claude-code`, worker model, 40 turns, 30 minutes), stage `build`. First lane of the trust-first plan (PLAN-ROUND4 phase T3).

**Written fresh; mappings from the owner's harness can be merged in later.** The owner's original migration harness was not available when this was built. Everything below comes from the converter in `engine/migrate/`; add or change a mapping there and in its tests.

## How it works

1. **Converter first (deterministic, no model).** `engine/migrate/` reads the GitLab files and writes the workflow (default `.github/workflows/ci.yml`), `migration-report.json` and `MIGRATION.md`. Every construct found is `mapped`, `approximated` (with the reason) or `unmapped` (becomes an open question). Nothing is dropped silently.
2. **Agent second.** It resolves only what the converter left open, using the repo itself (scripts, Makefiles, docs): it edits the jobs that carry an open item and writes `migration-resolutions.json` with one entry per open item (resolved, or a specific question for a person). It must not rewrite jobs that were fully mapped.
3. **Checks (deterministic, `checks/`).** Any failure turns the run into `needs_human`.

| Check | Fails when |
|---|---|
| `yaml_valid` | a generated workflow does not parse, or has no `on` or no job |
| `report_complete` | a source job (read again from the GitLab files) is missing from the report, or `migration-resolutions.json` is missing, malformed, names an unknown item or skips an open item. It also re-renders `MIGRATION.md` from the report and the resolutions |
| `no_inline_secrets` | a credential-looking value or a literal value under a secret-looking key is in a workflow |
| `env_no_shell_refs` | an `env:` value (workflow, job or step) holds `$NAME` or `${NAME}` outside `${{ }}`: GitHub does not expand it, the job would get it literally |
| `permissions_present` | the workflow has no top-level `permissions:`, or one of them is `write` |
| `actions_pinned` | a `uses:` is neither a 40-character commit SHA nor flagged with `# pin: replace with commit SHA` |
| `actionlint` | `actionlint` is on PATH and reports findings. Without it the check passes and records "actionlint not available" |
| `mapped_unchanged` | a job the converter mapped without any open item was changed or removed, or workflow-level settings changed without an open item |
| `result_summary` | `outputs.pr_body` lacks the mapped/approximated/unmapped counts or the `MIGRATION.md` link, `outputs.mapping_summary` differs from the report, or `outputs.manual_baseline_minutes` differs from the configured value |

The checks are thin scripts around `engine/migrate/verify.py`, which `runtime/local.py` also uses.

## Run it

**Local mode (a person, in their own checkout; how workflow files change without a client identity):**

```
python3 <engine>/runtime/local.py migrate-ci --repo . [--with-agent] [--templates PATH] [--out .github/workflows]
```

Without `--with-agent` it runs the converter and the checks only (no model, works offline). With `--with-agent` it runs this bundle through `actions/bundle-runner/runner.py` and the normal adapter in a throw-away copy of the checkout (the runner deletes `.claude/` and `.mcp.json` where it works) and copies the changes back. It never commits or pushes: review `MIGRATION.md`, then `git add`, `git commit` and `git push origin` yourself. Existing different output files are not overwritten without `--force`.

**CI mode:** the `factory-migrate` workflow ("Run workflow" in the Actions tab, or the dashboard hand-off) calls `engine-migrate.yml`. See "CI mode" below.

## CI mode

Use it when a work item should produce a pull request without anyone running a command: a person starts `factory-migrate` with the issue that tracks the migration. The pull request goes through the normal gate (code review), with the same receipt, attestation and `Controls:` line as other lanes.

| Input | Meaning |
|---|---|
| `issue_number` (required) | The work item: status comments, the receipt and the branch `factory/<issue>-migrate-ci` use it |
| `target_repo` | `owner/name` in the factory repo's account; empty means the factory repo. `.gitlab-ci.yml` must be at its root |
| `templates` | Path, inside the target repo, of the golden-templates file (default `bundles.migrate-ci.templates`) |
| `manual_baseline_minutes` | How long this takes by hand, whole minutes (default `bundles.migrate-ci.manual_baseline_minutes`); goes into the receipt |

**Identity.** The pull request writes `.github/workflows/*`, which the workflow's built-in token can never do, so the run needs `FACTORY_IDENTITY` `client-app` (the App needs the Workflows permission) or `client-token` (a fine-grained token with Workflows read and write). With `github-token` the run stops in its first job, before any model runs, with the identity message and a pointer to local mode (`python3 <engine>/runtime/local.py migrate-ci --repo .`), which needs no identity. A target in another repo also needs the client identity (cross-repo); it must be in the same account.

**How it runs** (same agent/publish split as build, CONTRACTS.md sections 11 and 39):

1. `agent` job (read-only token, no keys): runs the converter on the target checkout, commits its output locally, runs this bundle, uploads `leg.json`, `result.json` and `changes.patch` (only the agent's edits).
2. `publish` job (fresh runner): validates the artifact, runs the converter again with the default branch's engine, applies the patch on top of that output (a patch made on other output is refused), enforces the bundle's limits, then **runs every check above again** and records them as the result's checks. Only a result that passes opens the pull request (a draft in shadow mode). A failed check sets the item to needs-human with the check's name.
3. The receipt records the versions that ran, the checks verified in the publish job, `manual_baseline_minutes` and the mapping counts (from the report the publish job's own converter wrote), is attested with the built-in token, and the `Controls:` line is added to the pull request.

Limits: the GitLab file at the repo root only; a second run after the default branch moved may need the old branch deleted; `actionlint` runs only where installed (it is not on the standard runner image). See `build/ISSUES.md` #68 to #70.

## Inputs and outputs

Inputs: `migration` (required: `report_path`, `summary`, `mapping_summary`, `source_files`, `generated`, `pr_body`, `open_items`; built by `migrate.migration_input(report)`), optional `work_item`, `config`, `repo`, `manual_baseline_minutes`.

`manual_baseline_minutes` comes from `--manual-baseline-minutes` or `bundles.migrate-ci.manual_baseline_minutes` in `factory.yml`. It is only passed through (the converter writes it into the report; the agent copies it into `result.outputs`) so receipts can later show manual against factory time. The weekly report (T5) does the comparison.

Result: `status` (`success` when every open item has a resolution or a question), `next: code-review`, `questions` (the unresolved ones), `outputs.slug`, `outputs.pr_body` (counts line and link to `MIGRATION.md`), `outputs.mapping_summary`, `outputs.manual_baseline_minutes`, `outputs.generated`. The PR body is the Proof: mapping summary plus a link to `MIGRATION.md`.

Optional factory.yml settings (the schema allows extra keys under a bundle entry):

```yaml
bundles:
  migrate-ci:
    use: core/migrate-ci@1
    manual_baseline_minutes: 480     # how long this migration takes by hand
    templates: .factory/golden.yml   # optional golden reusable workflows (below)
```

## What the converter maps

| GitLab | GitHub Actions | Status |
|---|---|---|
| `stages` | `needs` between jobs: a job waits for every job of the previous stage that has jobs. A job whose needed jobs may be skipped gets `!failure() && !cancelled()` (GitLab does not block on stages whose jobs were all skipped) | mapped |
| `needs` (list or `{job, artifacts, optional}`) | `needs`; `artifacts: false` skips the download; `optional` is approximated; other project/pipeline needs unmapped | mapped / approximated / unmapped |
| `script`, `before_script` | one `run` step (same shell, as in GitLab) | mapped |
| `after_script` | separate step with `if: always()` | mapped |
| `default:` and global `image`, `services`, `before_script`, `after_script`, `cache`, `variables` | applied to every job that does not set its own | mapped |
| `image` | `container.image` (`entrypoint` etc. ignored with a note) | mapped / approximated |
| `services` | `services` (hostname works in a container job; without a container it asks for ports) | mapped / approximated |
| `variables` (global, job) | workflow `env`, job `env`; references resolved where GitHub allows; `GIT_STRATEGY`, `GIT_DEPTH`, `GIT_SUBMODULE_STRATEGY` become checkout options; runner variables (`FF_*`, ...) unmapped | mapped / unmapped |
| `$CI_*` predefined variables | a small explicit table (`migrate/expr.py`, `PREDEFINED`): put in job `env` as `NAME: ${{ github.* }}` so scripts keep `$NAME`; unknown ones are unmapped with a question | mapped / approximated / unmapped |
| masked, protected, file or secret-looking variables | `${{ secrets.NAME }}` placeholder, value never copied, open question (rotate if the value was in git) | approximated |
| `rules:` with `if:` on branch, tag, merge request, pipeline source | job `if` plus `on:` triggers (`push`, `pull_request`, `workflow_dispatch`); order and `when: never` are kept; untranslatable conditions disable the job (`if: false`) and ask | mapped / unmapped |
| `rules:changes`, `exists`, `variables`, `workflow:rules`, schedules | not translated; `changes`/`exists` approximated (job runs more often), the others unmapped | approximated / unmapped |
| `only` / `except` | same as rules (refs, `branches`, `tags`, `merge_requests`, simple regexes); `variables`/`changes` approximated | mapped / approximated |
| `when: manual` | with `environment`: the environment (add reviewers). Without: `workflow_dispatch` boolean input | approximated |
| `when: on_failure`, `always` | `if: failure()`, `if: always()` | mapped |
| `allow_failure` | `continue-on-error` (`exit_codes` approximated) | mapped / approximated |
| `cache` | `actions/cache` (or `restore` / `save` by `policy`); `key:files` becomes `hashFiles` | mapped |
| `artifacts` | `upload-artifact` (paths, exclude, `expire_in` to `retention-days`, `when`); later jobs get `download-artifact` (`needs`, `dependencies` respected) | mapped / approximated |
| `artifacts:reports:junit` | uploaded as a plain artifact | approximated |
| other `artifacts:reports`, `expose_as`, `public` | none | unmapped |
| `parallel: N` / `parallel: matrix` | `strategy.matrix` (`fail-fast: false`, keys exported as env) | approximated / mapped |
| `retry`, `interruptible`, `coverage`, `release`, `inherit`, `secrets`, `hooks` | none | unmapped |
| `timeout` | `timeout-minutes` | mapped |
| `tags` | `runs-on: [self-hosted, <tags>]` with a question; no tags: `ubuntu-latest` | approximated / mapped |
| `environment` (name, url) | `environment` (`on_stop`, `action`, `auto_stop_in` unmapped) | mapped / unmapped |
| `resource_group` | `concurrency` (no cancel) | mapped |
| `id_tokens` | `permissions: id-token: write` | approximated |
| `extends`, YAML anchors, `<<` | resolved while reading | mapped |
| hidden jobs (`.name`) | not emitted (listed in the report) | mapped |
| `trigger:` (child/downstream pipelines) | disabled stub job (`if: false`) | unmapped |
| `include: remote`, `project`, `template`, `component` | not read | unmapped |
| `!reference` | script gets a failing placeholder line | unmapped |
| anything else | listed as `keyword '<name>'` | unmapped |

Generated YAML always has top-level `permissions: contents: read`; a job gets its own `permissions` only for the registry variables (`packages: write`) or `id_tokens`. Pinning: `actions/checkout`, `actions/upload-artifact` and `actions/download-artifact` use the commit SHAs already in this repo's workflows; `actions/cache` has no SHA in the repo, so it is emitted as a tag with `# pin: replace with commit SHA` and listed in the report.

## Golden templates (optional)

A client can keep reusable workflows ("golden templates"). `--templates PATH` (or `bundles.migrate-ci.templates`) points to a YAML file:

```yaml
repo: acme/golden-workflows          # used when a template has no `uses`
ref: v1                              # tag or commit SHA (a tag gets the pin comment)
templates:
  - kind: docker-build
    workflow: .github/workflows/docker-build.yml
    match: {stage: build, name: "docker", script_contains: "docker build"}   # all given keys must match
    with: {context: .}
```

A matching job becomes `uses: acme/golden-workflows/.github/workflows/docker-build.yml@v1` (keeping `needs` and `if`) and is reported as approximated, because its script, cache and artifacts are not migrated. Pass the template's secrets by hand.

## Limits

Denied paths: `.gitlab-ci.yml`, `migration-report.json`, `**/.env*`, `**/*.pem`, `**/*.key` (workflows are the output, so `.github/workflows` is not denied here). At most 30 files and 3000 changed lines. `include: remote/project/template` files are never fetched. The converter does not run the pipeline and cannot prove the migrated workflow is green; the PR's own checks do that.

## Tests

`tests/` has seven golden cases (`good`, `needs-human` and five policy violations: `bad-rewrites-mapped-job`, `bad-inline-secret`, `bad-unpinned-action`, `bad-no-resolutions`, `bad-summary`). Each has `base/` (a GitLab repo), `input.json`, `fake_result.json`, `case.json` (how resolutions are generated and what the test changes) and `expected.json`; `{placeholders}` in the JSON are filled by the test from the converter's report. They run with the fake adapter in `engine/tests/test_migrate_ci_bundle.py`. Converter unit tests and the realistic golden pipeline (`engine/tests/fixtures/migrate/realistic`, expected output in `realistic.expected`) are in `test_migrate_converter.py`; `runtime/local.py` is covered by `test_migrate_local.py`. Regenerate the golden files after an intended converter change with `UPDATE_GOLDEN=1 python3 -m unittest test_migrate_converter` (run from `engine/tests`) and read the diff.
