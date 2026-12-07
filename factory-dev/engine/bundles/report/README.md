# report

The weekly report of the PLAN success metrics. A script bundle: no model. Contract: CONTRACTS.md section 30. `engine-report.yml` runs `report.js` directly, so there is no `main.py`.

| File | Job |
|---|---|
| `metrics.js` | Pure functions. Each metric returns `{value, numerator, denominator, note, window_days}`. |
| `report.js` | Reads GitHub and `factory-data`, calls `metrics.js`, writes the report, comments, posts to Slack. |

## What it reads

- Issues of the factory repo (open, plus closed in the last 7 days) for the stage counts.
- Pull requests of the factory repo and every app repo in `factory.yml` that the token reaches, updated in the last 30 days. Spec PRs are the ones from `spec/*` branches, factory code PRs from `factory/<issue>-*`.
- `factory-data`: `receipts/` (newest 300), `activity/` of the window's months, `findings/index.json`, last week's report.

## Metrics

Rates are fractions (0.25 is 25%). `value` is `null` and `note` says why when a metric cannot be computed. The window is the last 7 days unless `window_days` says otherwise.

| Key | Definition |
|---|---|
| `spec_acceptance` | Spec PRs merged with at most 20 human-changed lines / spec PRs merged or closed in the window. |
| `pr_merge_rate` | Factory code PRs merged / merged or closed in the window. Open PRs are not counted. |
| `rework_rate` | Lines changed by people after the factory's last commit / lines in the factory's commits, over factory PRs merged in the window. Lines are additions plus deletions per commit; merge commits are ignored. |
| `revert_rate` | Factory PRs merged in the last 30 days that have a later merged PR titled `Revert "<title>"` in the same repo / factory PRs merged in the last 30 days. |
| `median_fix_days` | Median of `fixed_at - first_seen` for high and critical findings fixed in the window. Denominator: those plus high and critical findings still open. |
| `slop_per_1000_lines` | Blocking findings plus warnings / changed lines x 1000, read from the `slop-guard` proof line of factory PRs opened in the window. |
| `cost_per_merged_item` | Receipt cost of the window / distinct work items with a factory PR merged in the window. |

The report also holds `stages` (work items per stage label) and `activity` (events per name in the window). `previous` on each metric is last week's value.

## Output

`reports/<YYYY>-W<ww>.json` on `factory-data` (ISO week of the run), and one comment per week on the open issue titled `Factory weekly report` (created once by the bot, pinned when the token may). A rerun of the same week updates the file and the comment. With `policies.mode: paused` nothing is written. The Slack webhook is read from the secret `FACTORY_SLACK_WEBHOOK` and is never logged.
