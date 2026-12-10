# Pilot plan

A step-by-step plan for a [2 to 4]-week pilot of Lumen Factory in a client's GitHub. The setup guide ([CLIENT-SETUP.md](../docs/CLIENT-SETUP.md)) is written for the no-App mode; keep [TRUST-FIRST.md](../docs/TRUST-FIRST.md) and [SECURITY-REVIEW.md](SECURITY-REVIEW.md) section 3 open beside it. Where a step depends on something not yet verified on GitHub it says so; do the first week on a non-production repo.

## Prerequisites (agree these before day 1)

| # | Item | Who | Notes |
|---|---|---|---|
| 1 | A sponsor and a named reviewer on the client side | Client | Reviewers merge every PR the factory opens. |
| 2 | One non-production repo for week 1, then one real repo or app | Client | Default topology: the factory lives in the app repo. |
| 3 | Model access | Client | Their own Anthropic key or Bedrock role, as a repository secret. Check the provider's data terms with the client's security team. |
| 4 | A security review of [SECURITY-REVIEW.md](SECURITY-REVIEW.md) | Client security | Sign-off to run engine workflows in the repo. Nothing from outside the organisation is installed by default. |
| 5 | Baselines per kind, written down with their source | Client team and UST | Minutes one change takes a person by hand: bug fix, small feature, CVE fix. They go into `report.baseline_minutes` in `factory.yml` (ROI.md). The report is only as good as these. |
| 6 | Model price list | Client | `report.price` in `factory.yml`, key = the model name that appears in receipts. |
| 7 | Success targets in writing | Client and UST | See "Exit criteria". Use the [ROI calculator](roi-calculator.html) to set expectations; its inputs are estimates. |
| 8 | Who makes workflow-file changes | Client | Without a client identity, a named person does it in Claude Code (Person mode). Decide whether the pilot uses one (`client-app` or `client-token`, which are the client's own). |
| 9 | Plan check: artifact attestations | Client admin | Whether the client's GitHub plan offers them for the repo (ISSUES #67). Without it, receipts exist but are unsigned. |
| 10 | Repository setting: "Allow GitHub Actions to create and approve pull requests" | Client admin | Needed for the trust ladder and learnings PRs (ISSUES #72). |

## Week 0: spike on GitHub (UST, before the client starts)

Run the "to verify" items of SECURITY-REVIEW.md section 12 (#51 to #57, #67, #68, #69, #72) on a UST-owned test repo and record the answers in `build/ISSUES.md`. This changes what `github-token` mode can do for the client. Do not skip it for the first pilot.

## Week 1: set up and watch

1. Create the factory in the app repo; set variables and secrets (model credential only, in `github-token` mode).
2. Set `factory.yml`: apps, `report.baseline_minutes`, `report.price`, `currency`.
3. Set the autonomy level of each kind to `watch` or `propose` (the ladder's lowest levels): the factory works beside the team and reports; nothing is opened as a PR you did not ask for.
4. Run the setup check (`factory-setup`, mode `check`) and fix what it reports.
5. Confirm Stop the line works: set `FACTORY_STOP`, run a workflow, see it end with the notice, clear it.
6. Security team reads the permissions table and the first run's logs.

## Week 2: Bug and feature lane

1. Pick [N agreed] real bugs and small features from the client's backlog, with the client team.
2. Run them through the line (`/factory spec`, `build`, `retry`). Each opens a PR with a receipt and a proof block.
3. A person reviews and merges each PR; open questions in specs are answered by the client team.
4. Record the real hand-effort for each kind, to check the baselines in `report.baseline_minutes`.

## Week 3: CVE lane

1. Run sensors and scan against the pilot repo (code-scanning alerts work with the built-in token; Dependabot alerts may need a client identity, ISSUES #52).
2. Let the fix bundle open PRs for [N agreed] findings. Each has a regression test and a proof block.
3. A person reviews and merges each PR.
4. Collect the first report.

## Week 4 (optional): review and decide

1. Run the weekly report; read the business view with the client sponsor.
2. Export the evidence pack for the pilot's date range; an auditor or security engineer runs `verify_pack.py` on it offline.
3. Check the ladder's track record: does any kind meet the promotion thresholds? A promotion is a PR the client's owners approve, never automatic.
4. Close the loop with the security team: re-read the threat model gaps, [THREAT-MODEL.md](THREAT-MODEL.md).
5. Decide: continue, widen to more repos, or stop. Stopping leaves the client with their repo, the receipts, the evidence pack and any learnings files.

## What is measured and where it comes from

All from the pilot's own data (CONTRACTS.md section 30, ROI.md). A missing input shows `n/a` with a reason.

| Measure | Source | Caveat |
|---|---|---|
| CVEs closed, CVE exposure window (median and p90 days, open count, oldest open) | `findings/index.json` | Only for findings the factory's sensors saw |
| Hours saved | Merged factory changes x `report.baseline_minutes` | Baseline x count, not measured time; review time is not subtracted |
| Cost per change | Receipt token counts x `report.price`, over merged changes | Includes runs that did not merge; cache-read tokens not priced |
| Acceptance share | Ladder track record (`ladder/track-record.json`): merged / decided changes | Only decided (merged or closed) PRs count |
| Reverts, tests deleted | Ladder track record | Spot checks are not built (ISSUES #73) |
| Lead time for changes | PR opened to merged | Not first commit to release |
| Controls coverage | Receipt `controls` over merged changes | A claim says the record is complete, not that it is approved |
| Backlog burned | Issues closed minus opened, by `type:` label | |

## Exit criteria

Set numbers with the client in week 0; the table gives the form, not the values.

| Criterion | Target | Read from |
|---|---|---|
| At least [N] bugs and features merged by a person, each with a receipt and proof | [agreed] | Business report: hours saved; receipts |
| At least [N] CVEs fixed and merged; exposure-window median at or below [agreed] days | [agreed] | Business report: CVE exposure window |
| Acceptance share at or above [agreed %] | [agreed] | Ladder track record |
| Hours saved versus the client's own baselines | [agreed] | Business report: hours saved |
| Cost per change within [agreed] | [agreed] | Business report: cost per change |
| No change merged without a human review; no secret in an agent PR; no unexpected write permission found | zero | PR history; security team's check |
| Evidence pack verifies offline with `verify_pack.py` | pass | Auditor or security engineer |
| Security team sign-off, with open items listed | signed | [client process] |
| Stop the line tested | works | Week 1 step 5 |

## Risks to watch

| Risk | Mitigation |
|---|---|
| A built-in-token limit appears that the plan missed | Week 0 spike; fall back to Person mode or a client identity |
| Baselines contested | Write the source of each next to the number before the first run |
| Reviewers overloaded | Cap the number of open factory PRs; use the `propose` level first |
