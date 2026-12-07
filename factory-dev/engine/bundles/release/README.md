# release

Builds the release notes for one app. Script bundle (no model), stage `release`. Used by the `notes` job of `engine-release.yml` (CONTRACTS.md section 28).

## Inputs

Required: `app` (name), `version` (the tag, for example `release-20261208-1030`), `items`: `[{number, title, type, url, prs: [{ref, url}], proof: {checks_passed, checks_total}}]`, built by the workflow from the app's `ready-to-release` issues (type from the `type:` label, PRs and proof counts from the status comment meta). Optional: `config`, `run_url`.

## Output

`result.json`: `success` with `outputs.notes` (markdown), `outputs.version`, `outputs.items` (issue numbers), `outputs.prs` (refs) and `outputs.summarised` (always false for now). The same markdown is written to `notes.md` next to it. No items: `needs_human` with a question.

Notes are grouped by type (features, bug fixes, security fixes, pen-test fixes, chores); each line has the title, the issue link, PR links and the proof chip count (`3/4 checks passed`).

## Summary (not built yet)

`bundles.release.summarise: true` in factory.yml only adds a clear note to the notes saying a model summary was asked for but the agent does not exist yet; the list stays complete. Replacing this with a small read-only agent bundle is a later change; nothing else needs to move.

## Limits

Never touches the workspace (`deny_paths: ["**"]`), no network, no model. Text from issue titles is flattened to one line and stripped of `<`, `>` and square brackets before it goes into markdown.

## Tests

`tests/two-items`, `tests/no-items`, `tests/summarise`: `input.json` and `expected.json` (`status`, `contains`, `not_contains`). Run by `engine/tests/test_release_bundle.py`.
