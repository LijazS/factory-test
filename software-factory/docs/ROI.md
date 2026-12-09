# ROI: the business numbers in the weekly report

The weekly report (CONTRACTS.md section 30) opens with a **Business view**: hours saved, cost per change, CVE exposure window, backlog burned, migrations, the four DORA measures and controls coverage. This page says how each number is computed and what the client has to set. Decision: ADR-042. Code: `factory-dev/engine/bundles/report/business.js`.

## Rules

1. **Every number comes from data the factory already holds** (receipts, issues, pull requests, the findings index, release records) **or from a value the client sets in `factory.yml`**. Nothing is estimated.
2. **A missing input gives `n/a` and a reason**, in the pinned issue, the Slack text and the report JSON (`value: null`, `note`). It never gives zero or a guess. (Zero is used only where zero is true, such as "no migration was merged".)
3. **Each line shows its basis** in plain words, so a reader can check it.
4. **The window is the last 7 days** (up to the run time). "Last week" is the 7 days before, computed from the same data, not copied from an older report.
5. **The seven success metrics are unchanged.** The business numbers are an addition (`business` in the report JSON).

## What the client sets

```yaml
report:
  baseline_minutes:        # minutes one change of this kind takes a person by hand
    feature: 480
    bug: 120
    sec-fix: 90
    migrate-ci: 960
  price:                   # per million tokens; key = model name as in the receipts
    <model-name>: { input: <price>, output: <price> }
  currency: USD
```

- The baselines are the client's own estimate of manual effort. Get them from the team that does the work, write down where the number came from, and review them each quarter. The report is only as good as these.
- The price list is the model provider's. The key must equal the `model` in the receipts (`factory-data/receipts/`). A receipt whose model has no price is left out and counted in `receipts_unpriced`.
- Kinds: `feature` (bundle `dev`), `bug` (`bugfix`), `sec-fix` (`sec-fix`), `migrate-ci` (`migrate-ci`). Any other bundle that opens a PR is its own kind under its bundle name. A merged factory PR with no receipt is `unclassified` and gets no hours.

## How each number is computed

| Number | Formula | Inputs | `n/a` when |
|---|---|---|---|
| Hours saved | Per kind: merged factory changes in the window x `report.baseline_minutes.<kind>`, divided by 60; summed. A migrate-ci change uses its receipt's `manual_baseline_minutes` when present. **Human review time is not subtracted**: the factory does not measure it, and the report says so. | merged factory PRs (`factory/*`), their newest receipt (`bundle`), `report.baseline_minutes` | no baseline for any merged change. Kinds without a baseline are named and left out of the total. |
| Cost per change | Per receipt: input tokens / 1,000,000 x `price.input` + output tokens / 1,000,000 x `price.output`. Total of the window's receipts, divided by factory changes merged in the window. Also per kind. Cache-read tokens are not priced. | receipts (`model`, `input_tokens`, `output_tokens`), `report.price`, `report.currency` | no price set; no receipt in the window; no receipt with token counts and a priced model. Receipts left out are counted. A missing currency is stated. |
| CVE exposure window | Days from `first_seen` to `fixed_at` for findings fixed in the window: **median** and **90th percentile** (nearest rank: the value at position ceil(0.9 x n) of the sorted list). Also: findings still open at the end of the window and the age of the oldest. The same four numbers for the window before. | `findings/index.json` (all severities) | there is no index. With no fix in the window the median is `n/a` but the open counts are still given. |
| Backlog burned | Work items closed minus work items opened in the window, by `type:` label (`other` without one). | issues of the factory repo (`created_at`, `closed_at`, labels) | never `n/a`; zero when nothing moved. |
| Migrations | Merged migrate-ci changes in the window; the sum of jobs mapped, approximated and unmapped, and of open questions, from their receipts. | receipts (`migration`) | job totals and questions are `null` when the receipts carry no `migration` counts. |
| Deployment frequency | Releases recorded in the window. | `releases/<app>/<version>.json` | no release record at all (`apps[].release` not set). |
| Lead time for changes | Median hours from the factory PR being opened to it being merged into the default branch. The first commit and the production release are **not** measured. | factory PRs | no factory PR merged in the window. |
| Change failure rate | Failures / (merged factory PRs + merged PRs labelled `hotfix`) in the window. A failure is a `hotfix` PR, or a factory PR later reverted by a merged PR titled `Revert "<title>"`. | PRs and labels | nothing merged. |
| Time to restore | Median hours from open to close for issues labelled `incident` closed in the window. | issues | no incident closed. |
| Controls coverage | Merged factory changes whose newest receipt lists the control, over merged factory changes, per control; and the share claiming at least one. | receipts (`controls`) | no change merged. A change without a receipt counts as not claiming. |

A control claim says the change record is complete. That a person approved the change is shown by its pull request.

## Worked example (made-up inputs, not a real client)

**Example only.** A made-up team sets `baseline_minutes` of feature 480, bug 120, migrate-ci 960; `price` for one model of 3 input and 15 output per million tokens; `currency: USD`.

In one week it merges 5 factory changes: 1 feature, 2 bug fixes, 1 CI migration whose receipt says `manual_baseline_minutes: 600`, and 1 with no receipt.

**Hours saved.** Feature 480 min + bugs 2 x 120 = 240 min + migration 600 min (the receipt wins over 960) = 1,320 min = **22 hours**. The change with no receipt gets nothing and is named as left out.

**Cost per change.** Receipts with token counts: feature 1,000,000 in and 100,000 out = 1 x 3 + 0.1 x 15 = 4.50; bug fix 2,000,000 in and 200,000 out = 6 + 3 = 9.00; migration 500,000 in and 50,000 out = 1.50 + 0.75 = 2.25. Total 15.75 USD over 5 merged changes = **3.15 USD per change**. Two receipts without token counts are left out and counted.

**CVE exposure window.** Four findings fixed this week after 5, 2, 14 and 7 days. Sorted: 2, 5, 7, 14. Median = (5 + 7) / 2 = **6 days**. 90th percentile: position ceil(0.9 x 4) = 4, so **14 days**. Two findings are still open; the oldest was first seen 10 days ago.

**Controls coverage.** Of the 5 changes, 3 have a receipt that claims SOC2-CC8.1 (60%), 1 also claims ISO27001-A.8.32 (20%), 1 has a receipt that claims nothing and 1 has no receipt.

These are the same numbers as the seeded test in `factory-dev/engine/tests/report_business.test.js`, so the arithmetic is checked on every run of `check.sh`.

## Reading the numbers honestly

- Hours saved is **baseline x count**. It says what the work would have cost at the client's own estimate, not what was measured. It is a claim about avoided effort, not about time spent.
- Cost per change includes runs that did not end in a merge, because the client paid for them.
- DORA lead time starts at the PR, not the first commit, and stops at the merge, not the release.
- The report never compares to numbers from outside the client's repo.
