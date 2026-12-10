# Plan: round 4 — trust-first, no GitHub App

Written 2026-12-10. Approved direction: [TRUST-FIRST.md](../software-factory/docs/TRUST-FIRST.md), ADR-040 to ADR-042.
Rounds 1–3 (PLAN.md phases 0–7, PLAN-NEXT.md) built the engine. This round **reshapes** it; it doesn't start over.

## Goal

A client can run the factory with **nothing installed from outside their organisation**:
- the built-in token by default
- their own identity only where they choose it

Every change carries evidence an auditor and an executive can read. The first sellable lane is **CI migration** (GitLab to GitHub Actions), followed by the CVE loop that already exists.

## Phases

Each phase ends with working, tested code, updated docs and an exit test. Opus plans and reviews; Sonnet subagents build; `bash factory-dev/scripts/check.sh` passes before every commit.

| # | Phase | Delivers | Exit test |
|---|---|---|---|
| T0 | Re-baseline docs | TRUST-FIRST.md, this plan, ADR-040–042, AGENTS.md intent, README, SELF-RUNNING, banners on App-era docs, commit rules | Owner signs off |
| T1 | Identity layer | `identity` action replaces `app-token`. Modes `github-token` (default), `client-app`, `client-token`, chosen in `factory.yml` (`identity.mode`). Every workflow switched to it. In-repo topology (factory files live in the app repo) is the default. Engine read from a private org repo via the Actions access setting, not a token. Jobs that need workflow-file writes or cross-repo access fail early with a clear "needs client identity or Person mode" message | All engine tests pass. On factory-test with **no App secrets at all**, a bug order runs intake → fix → PR → verify → receipt |
| T2 | Dashboard without sign-in | Snapshot JSON published by `factory-pages`. Dashboard reads only the snapshot. All actions become GitHub handoff links. `factory-command` workflow: fixed `/factory` grammar, write-access check, no comment text to models. Sign-in helper and App auth code moved to `archive/`. DASHBOARD.md rewritten | Dashboard on factory-test shows live items, and every button completes through GitHub with no token in the browser. Injection tests on command comments pass |
| T3 | **Removed by ADR-043.** `migrate-ci` lane | Bundle ported from the migration harness: reads `.gitlab-ci.yml` and includes, maps jobs/stages/variables/rules to Actions, uses golden templates if configured, writes workflows plus a mapping report and open questions. Two run modes: **local** (`factory-dev/engine/runtime/local.py` runs the bundle in the developer's checkout, for Claude Code; the person reviews and pushes) and **CI** (client identity only). Verify job on the PR: actionlint, zizmor, a dry run where possible. Receipt records manual-vs-factory time | A sample GitLab pipeline (several stages, rules, variables, cache, artifacts) migrates locally, the PR passes verify, and its receipt shows the mapping report |
| T4 | Evidence packs | Receipt schema adds model/prompt/bundle versions and a `controls` map (SOC 2 CC8.1, ISO 27001 A.8.32, ITIL change record). Receipt attested with `actions/attest` (built-in token). `factory-evidence` export groups by control. Verification script for auditors | An exported pack verifies offline. Each receipt lists its controls |
| T5 | Business report | Report adds hours saved (`report.baseline_minutes` per kind in `factory.yml`), cost per change (tokens × `report.price`), CVE exposure window, backlog burned, migrations done, DORA trend. ROI tile on the dashboard | Report numbers match a hand calculation on seeded receipts |
| T6 | Trust ladder and learnings | Promotion thresholds in `factory.yml` (orders, acceptance %, zero reverts in N days) computed from receipts. A promotion PR is opened only when met, and owned by CODEOWNERS. Learnings: review requested-changes become proposed rules in `.factory/learnings/`, accepted by PR and fed into bundle prompts | Seeded history triggers exactly one correct promotion PR. An accepted learning shows up in the next run's prompt |
| T7 | Pilot kit and pitch | CLIENT-SETUP rewritten (no App, under one hour for built-in-token mode); a security review pack (permissions per mode, data flows, threat model including prompt injection); ROI calculator; pitch deck for UST leads. Re-run the round-2 adversarial testers in built-in-token mode | Fresh setup on a second repo by following the guide only. Testers find no critical or high issues |

## Order and parallel work

- **T1 first:** everything else depends on it.
- **After T1:** T2 and T3 run in parallel (different folders).
- **Then:** T4 and T5 in parallel, then T6, then T7.

Each phase gets one Opus plan, two or three Sonnet builders split by folder, an Opus review of every diff and the full check suite, then a commit per checklist item.

## Rules for this round

- **Simplicity:** no new services, databases or frameworks. Anything that doesn't fit the built-in token is labelled "client identity" and kept optional.
- **Git:** plain git only. Claude commits locally and the owner pushes with `git push origin`. `gh` only reads runs and logs.
- **Authorship:** commits carry only the owner as author, with no Claude author, co-author or session trailers.
- **App-era code:** goes to `archive/` with a README saying why. It isn't deleted.

## Risks

| Risk | Mitigation |
|---|---|
| A built-in-token limit appears that the plan missed | T1 starts with a spike on factory-test that checks each assumption (ruleset bypass for Actions, `workflow_dispatch` from the token, private engine access). Findings go into ISSUES.md before building |
| Private data on Pages | Snapshot holds only what the dashboard shows. Private Pages (Enterprise Cloud) recommended; ADR-027 options remain |
| Migration accuracy on complex pipelines | The mapping report lists every unmapped construct as an open question for the person; nothing is silently dropped |
| ROI claims | Numbers come only from receipts and the client's own baselines, never invented |
