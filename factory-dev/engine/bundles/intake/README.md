# intake

Turns a new issue into a classified work item. A deterministic script: no model, no network, no write access. It never closes an issue.

Runtime: `script` (runs `main.py`). Input: `$INPUT_JSON`. Output: `$OUTPUT_DIR/result.json`.

## Inputs

| Key | Notes |
|---|---|
| `work_item` | `number`, `title`, `body`, `labels` |
| `config` | the full `factory.yml` as JSON (`apps`, `policies.risk_tiers`) |
| `open_items` | optional `[{number, title}]` of other open items, for duplicate detection |

## Rules

1. **Form parsing.** Sections that start with `### <Label>` are read as fields. `_No response_` means empty. Labels map to keys by keyword: `app`, `problem`, `acceptance` ("How will we know..."), `out_of_scope`, `what_happened`, `steps`, `priority`; any other label becomes a snake_case key.
2. **Type.** The existing `type:*` label, otherwise `feature`.
3. **App.** The form field `App` if it names an app in `config.apps` (case-insensitive); otherwise the only app when there is exactly one; otherwise `needs_human` with a question listing the apps.
4. **Tier.**
   - Tier 2 when the chosen app has `criticality: critical` or any of its repos has `sensitive: true`. (`tier2_if.paths_match` cannot be checked before code is read, so it is ignored.)
   - Tier 0 when a kind in `policies.risk_tiers.tier0` equals one of the issue's labels, or appears in the title with `-` read as a space (`typo`, `dependency patch`, `config value`).
   - Otherwise tier 1.
5. **Duplicate.** If another open item has the same title after lowercasing, removing punctuation and collapsing spaces, the result is `needs_human` with "Looks like a duplicate of #N".
6. **Required fields.** Feature needs `problem` and `acceptance`; bug needs `what_happened` and `steps`. Each empty one adds a specific question.

7. **Sensor issues** (label `source:sensor`, CONTRACTS.md §21). They have no form, so the app comes from the `app:<name>` label and the required-fields check is skipped. `next` is set only when the app's `autonomy.mode` is `open-prs` or `pass-on-its-own`; in `watch` (the default) and `propose` the result has no `next` and the summary is "Waiting for a person to start (<mode> mode)", so the item stays at `intake`. `outputs.source` is `sensor`. The workflow still never dispatches in paused mode.

All questions are collected, so a person answers once.

## Output

| Field | Value |
|---|---|
| `status` | `success`, or `needs_human` (with `questions`) |
| `summary` | one paragraph |
| `labels` | `type:<t>`, `app:<name>`, `tier:<n>` (only the ones that are known) |
| `next` | success only: `spec-drafting` for feature and chore, `fixing` for bug, vuln and pentest |
| `outputs` | `{type, app, tier, fields}` |

Tier 0 still reports the next stage by type; skipping the spec for tier 0 is left to the stage workflow.

## Tests

`tests/<case>/input.json` and `expected.json`. `expected.json` holds the fields to compare; `questions_contain` lists text that must appear in the questions. Run by `engine/tests/test_bundles.py`.
