# Handoff: Lumen Factory round 4 (trust-first, no GitHub App)

You are taking over the Lumen Factory build in this repo (`factory-ui-eg`). Round 4 was built and committed locally overnight on 2026-12-10 and has **not run on GitHub yet**. Your job is to (A) independently validate what was built, then (B) finish what's left. Don't take this note's word for anything: check it against the code.

## Rules (from the owner, non-negotiable)
- Commits are authored by the owner only. Use `git -c user.name=LijazS -c user.email=lijazsalim@gmail.com commit ...`. Never add `Co-Authored-By`, session links, "Generated with" or any mention of Claude in commits, PRs or files. If your tool adds attribution trailers automatically, turn that off first.
- Plain git only. `gh` may only **read** (workflow runs, logs). Never push with `gh`.
- Don't push unless the owner says so. He pushes with `git push origin` (remote `origin` = LijazS/factory-test). The history was rewritten, so the first push needs `git push --force-with-lease origin main`, and that is his call.
- Keep designs simple; no new services, databases or frameworks.
- Don't invent facts. Anything about GitHub behaviour that you can't confirm goes into `build/ISSUES.md` as "to verify".
- Read `AGENTS.md` first; it is the single source of agent instructions.

## Where things are
- Direction: `software-factory/docs/TRUST-FIRST.md`. Decisions: ADR-040 (no outside identity), ADR-041 (dashboard holds no tokens), ADR-042 (trust-first positioning) at the end of `software-factory/docs/DECISIONS.md`.
- Plan: `build/PLAN-ROUND4.md` (phases T0–T7). Status: `build/PROGRESS.md`. Problems and assumptions: `build/ISSUES.md` (#1–#83). Interfaces: `factory-dev/engine/CONTRACTS.md` (§10 identity, §14 receipts, §31 evidence, §39 migrate, §40 ladder, §41 learnings, §42 snapshot, §43 command).
- Code: `factory-dev/` (engine, dashboard, github-app, template). Engine workflows live in the root `.github/workflows/engine-*.yml`, with dogfood callers `factory-*.yml`; template callers are under `factory-dev/template/.github/workflows/`.
- Round 4 commits: `git log --oneline 1955ff7..HEAD` (13 commits, HEAD `9516dc4` at handoff).
- Checks: `bash factory-dev/scripts/check.sh`. If the folder is slow, run it on a copy: `rsync -a --delete --exclude node_modules <repo>/ ~/work/repo/ && cd ~/work/repo && bash factory-dev/scripts/check.sh` (about 45 s).
- git housekeeping: leftover git lock files were moved into `.git/stale-locks/` (safe to delete). The local branch `backup/before-trailer-rewrite` holds the pre-rewrite history.

## What was done (claimed; verify each)
| Phase | Claim | Main files |
|---|---|---|
| T0 | Docs re-baselined for trust-first; ADR-040/041/042; AGENTS.md intent and authorship rule | `TRUST-FIRST.md`, `build/PLAN-ROUND4.md`, `AGENTS.md` |
| T1 | `identity` action picks the token by repository variable `FACTORY_IDENTITY` (`github-token` default, `client-app`, `client-token`), masks it, sets the trusted bot login, and fails early when a job `needs` cross-repo or workflow-file writes in github-token mode. App token steps run only in client-app mode. `ENGINE_SYNC_TOKEN` removed | `factory-dev/engine/actions/identity/`, every `engine-*.yml`, `tests/identity.test.js`, `tests/test_identity_workflows.py` |
| T2 | Dashboard reads only `data/snapshot.json` (published by `engine-pages` every 15 min, on demand, after reconcile); no token or sign-in. Buttons hand off to GitHub (prefilled issue form, copied `/factory` command, Run-workflow page, PR link). `engine-command.yml` is the single `/factory` listener: fixed grammar on the first line (verbs spec, build, revise, retry, investigate, qa, stop, resume-line), write-access check before parsing, comment text only in env vars. Sign-in helper moved to `archive/` | `factory-dev/dashboard/src/`, `actions/snapshot/`, `actions/command/`, `engine-pages.yml`, `engine-command.yml` |
| T3 | `migrate-ci` lane: deterministic GitLab CI → Actions converter (every construct mapped/approximated/unmapped with a question), bundle where the agent only resolves open items, local mode `python3 factory-dev/engine/runtime/local.py migrate-ci --repo .` (Person mode, never commits or pushes), CI mode `engine-migrate.yml` (needs a client identity for workflow files). Written fresh: the owner's original harness wasn't available | `factory-dev/engine/migrate/`, `bundles/migrate-ci/`, `runtime/local.py`, `runtime/ci_migrate.py`, fixtures in `tests/fixtures/migrate/` |
| T4 | Receipts carry bundle hash, prompt sha256, engine version, spec approvers and a `controls` list (SOC 2 CC8.1, ISO 27001 A.8.32/8.25/8.29/8.15, ITIL change record) claimed only when the evidence fields are filled. Activity log is now actually hash-chained (it wasn't before). Evidence export adds `controls/`, `AUDITOR.md` and the chain head; `verify_pack.py` verifies offline. Receipts and packs attested with `actions/attest-build-provenance` | `schemas/controls.json`, `actions/record-activity/`, `actions/evidence/` |
| T5 | Weekly report `business` block: hours saved, cost per change, CVE exposure window, backlog burned, migrations, DORA, controls coverage; null with a reason when input is missing | `bundles/report/business.js`, `software-factory/docs/ROI.md` |
| T6 | `engine-ladder.yml`: track record per kind from receipts, one promotion PR when `ladder.promote` thresholds are met (never merges); harm writes a demotion record that intake applies at once. Learnings: review comments from writers become proposed rules in `.factory/learnings/`, and merged rules are staged from the default branch into an escaped, size-capped team-rules block | `actions/ladder/`, `actions/learnings/`, `runner.py` |
| T7 | Pilot kit: security review (with a generated permissions table), threat model, ROI calculator page, pitch outline, pilot plan | `software-factory/pilot/` |
| Review | Independent review: 0 critical, 1 high, 6 medium, 8 low. High, M1–M4 and the lows fixed with tests; M5 and M6 recorded only | ISSUES #80–#83 |

Last recorded result: `check.sh` exit 0, Python 875, engine Node 497, dashboard 69; schemas, configs and 79 workflow files parse. actionlint and zizmor were **never run** (they couldn't be installed on that machine).

## A. Validate (do this first, report before changing anything big)
1. Run `check.sh` and confirm the numbers. Install and run `actionlint` and `zizmor` on `.github/workflows/` and `factory-dev/template/.github/workflows/`, then fix what they find.
2. Security re-check, with your own eyes:
   - no untrusted text (titles, bodies, comments, branch names, file contents) reaches `run:` through `${{ }}` or a model prompt as instructions
   - no agent job holds a write token, App key, client token, `id-token` or `attestations` permission
   - the `/factory` grammar and permission order in `actions/command/`
   - the team-rules block in `learnings.py` can't be broken out of
   - what `build_snapshot.py` publishes to Pages
   - the migrate publish checks in `migrate/verify.py` (allow-list of changed paths, write permissions, `pull_request_target`, `secrets: inherit`, event data in `run:`, pin flags)
3. Wiring: every `engine-*.yml` has a dogfood and template caller with matching inputs, secrets and permissions (a caller must grant at least what the called jobs request). Every referenced action path exists. Run `python3 factory-dev/scripts/package.py v0.0.0 testorg /tmp/pkgout --allow-dirty` and grep the output for stale names (`auth-helper`, `FACTORY_APP_CLIENT`, `ENGINE_SYNC_TOKEN`, `app-token` outside client-app mode).
4. Logic spot checks:
   - the ladder: demotion persists until a merged ladder PR, and harm at open-prs demotes one level
   - the hash chain, with code-point key order and month-to-month chaining
   - `business.js` against its hand-calculated tests
   - one golden migrate fixture read by hand, checking it is correct Actions YAML
5. Docs: grep for stale App-era statements ("sign-in helper", "Sign in with", "setup token", "one GitHub App"). `DECISIONS.md` and `PLAN.md` are allowed to keep history. Confirm CONTRACTS headings are unique (`tests/test_contracts_refs.py`).
6. Commits: `git log --format='%an|%cn|%B' | grep -ci claude` must be 0.

## B. What's left
1. **On GitHub (after the owner pushes):**
   - **T1 exit test:** on LijazS/factory-test, with **no App secrets** and `FACTORY_IDENTITY` unset, a bug order runs intake → fix → PR → verify → receipt.
   - **T2 exit test:** the dashboard shows live items from the snapshot, and every button completes through GitHub; command-comment injection attempts are refused.
   - Verify each "to verify" row in ISSUES, then close it or fix it. These cover:
     - #51: does `workflow_dispatch` from the built-in token start a run?
     - #52: can the built-in token read Dependabot alerts?
     - #53: ruleset bypass for Actions
     - #54: tags and PRs by the built-in token not triggering workflows
     - #55: Pages management
     - #56: team membership for pen tests
     - #57: private engine repo access setting
     - #66: callers granting `id-token`/`attestations`
     - #67: attestations on private repos per plan
     - #68: App `permission-workflows`
     - #69: `spec_approval` on real PRs
     - #72: "Allow GitHub Actions to create and approve pull requests"
     - #74–#76: handoff URLs, `workflow_run` after reconcile, variables write
2. **migrate-ci on a real pipeline:** get one of the owner's real `.gitlab-ci.yml` files, run local mode, and compare with a hand migration. Merge any mappings from the owner's original harness if he provides it.
3. **ISSUES #80 (M5):** pin `pip install` and `npm install -g @anthropic-ai/claude-code` versions, with hashes where possible, in jobs that hold tokens (start with `engine-migrate.yml` publish).
4. **ISSUES #81 (M6):** document fine-grained, narrowly scoped `FACTORY_CLIENT_TOKEN` guidance in CLIENT-SETUP and SECURITY-REVIEW.
5. **ISSUES #82:** re-render `software-factory/diagrams/*.svg` from the updated Mermaid in the docs.
6. **T7 exit test:**
   - do a fresh setup on a second repo by following `software-factory/docs/CLIENT-SETUP.md` alone
   - re-run the round-2 adversarial testers (see `build/TEST-RUN-STATE.md`) in github-token mode
   - target: no critical or high findings
7. **Gaps listed in `software-factory/pilot/THREAT-MODEL.md`** (decide with the owner before building):
   - no egress lock on spec/review/qa/investigate/migrate agent jobs
   - no rate limit on command comments
   - no secret scan of agent output
   - no external anchor for the hash chain
8. **Small leftovers:**
   - the empty folder `software-factory/examples/auth-helper/`
   - `spot-check-failed` activity lines are never written yet (ISSUES #73)
   - there is no merge job for "pass on its own"

## How to report back
Keep `build/PROGRESS.md` and `build/ISSUES.md` up to date as you go. At the end, give the owner a short summary covering:
- what you validated, and the result of each check
- what you fixed, with commit hashes
- what still needs him (pushes, GitHub settings, decisions)
