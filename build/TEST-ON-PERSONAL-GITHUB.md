# End-to-end test on your GitHub account with your Claude subscription

This guide takes the factory from a fresh push to every lane tested once, on **your own GitHub account** (`lijaz-s`), in the **private** repo `lijaz-s/factory-ui-eg`, using your **Claude subscription** instead of an API key. The factory builds itself (the dogfood config, `factory-dev/dogfood/factory.yml`).

Work through the parts in order. Each part says what to do, what you should see, and what to write down. When something goes red, tell Claude "check" and it will read the run.

---

## Part 0 — Before you start

### 0.1 Company and account checks (do these first)

- **Ask before you use a personal subscription on company code.** This account is your company GitHub account. Your Claude subscription token will read this repo's code and issues. Confirm your company allows that, and that the repo holds no client or confidential data.
- **Know your GitHub plan.** Settings → Billing and plans. Some features need GitHub Pro (or a Team/Enterprise org) on **private** repos:

| Feature | Free plan, private repo | Pro / Team / Enterprise |
|---|---|---|
| Actions | 2,000 minutes/month | More minutes |
| GitHub Pages (dashboard) | Not available | Available |
| Environments with required reviewers (release gate, pen-test environment) | Not available | Available |
| Rulesets (specs branch rule) | Not available | Available |

If you're on Free, the guide marks the parts to skip, or you can make the repo public for the test.

- **If your account is managed by your company (an "Enterprise Managed User", name ends in `_shortcode`),** you may not be allowed to create GitHub Apps. Then ask your GitHub admin to create the App in the company org, or test on a non-company account.

### 0.2 What you need on your PC

- Git, and the repo pushed (`git push origin main`).
- Claude Code, logged in with your Claude subscription (`claude` works in a terminal).
- Optional: `gh` (read-only use, for watching runs: `gh run list`, `gh run view --log-failed`).

### 0.3 Keep it safe while testing

- `policies.mode: shadow` stays on: every PR the factory opens is a **draft**, nothing merges unless you merge it.
- The stop switch is ready (Part 9): one variable halts everything.
- Budget: Actions minutes on a private repo are limited, and each agent run uses your Claude plan's limits. Test one item at a time.

---

## Part 1 — Repo settings

1. **Actions:** Settings → Actions → General.
   - Actions permissions: *Allow all actions and reusable workflows*.
   - Workflow permissions: *Read repository contents*, and tick *Allow GitHub Actions to create and approve pull requests*.
2. **Pages** (Pro only on private repos): Settings → Pages → Source: *GitHub Actions*.
3. **Issue forms:** copy `factory-dev/template/.github/ISSUE_TEMPLATE/` to `.github/ISSUE_TEMPLATE/` at the repo root, commit, push. Intake reads the `### ...` sections the forms produce.
4. **CODEOWNERS** (optional for this test): the template's `factory-dev/template/.github/CODEOWNERS` is for client repos. Skip it here.

**Check:** the Actions tab lists the workflows and the CI runs on your last push are green.

---

## Part 2 — Create your GitHub App

Your profile → Settings → Developer settings → GitHub Apps → **New GitHub App**.

| Field | Value |
|---|---|
| Name | `lijaz-factory` (any unique name) |
| Homepage URL | `https://github.com/lijaz-s/factory-ui-eg` |
| Webhook | **Untick Active** (the factory doesn't use webhooks) |
| Where can it be installed | Only on this account |

**Repository permissions** (full list with reasons: `factory-dev/github-app/permissions.md`):

| Permission | Access |
|---|---|
| Actions | Read and write |
| Checks | Read and write |
| Contents | Read and write |
| Issues | Read and write |
| Metadata | Read-only |
| Pages | Read and write |
| Pull requests | Read and write |
| Variables | Read and write |
| Workflows | Read and write |
| Code scanning alerts | Read-only |
| Dependabot alerts | Read-only |

Then:
1. **Create GitHub App.** Note the **App ID**.
2. **Generate a private key.** A `.pem` file downloads. Keep it out of the repo.
3. **Install App** → your account → *Only select repositories* → `factory-ui-eg` (add `factory-holdout` later in Part 6).

---

## Part 3 — Claude subscription token and secrets

1. On your PC: `claude setup-token`. Copy the token (starts with `sk-ant-oat01-`).
2. Repo → Settings → Secrets and variables → Actions → **New repository secret**:

| Name | Value |
|---|---|
| `FACTORY_APP_ID` | App ID from Part 2 |
| `FACTORY_APP_PRIVATE_KEY` | Whole `.pem` file, including the BEGIN/END lines |
| `CLAUDE_CODE_OAUTH_TOKEN` | Token from step 1 |

Leave `ANTHROPIC_API_KEY` unset; the engine uses whichever is present.

---

## Part 4 — Setup (lane: setup)

Actions → **factory-setup** → Run workflow:
1. mode **check**. Open the run summary: a table of ok / warn / fail with fixes.
   - Expected warnings: dashboard on a `github.io` address (fine), specs ruleset (needs `FACTORY_SETUP_TOKEN` or a manual step; skip for the test), Pages (on Free).
   - Must be ok: the three secrets, the App token.
2. mode **apply**. Creates labels, the `factory-data` branch, and turns on Pages (Pro).

**Check:** Issues → Labels shows `stage:*`, `type:*`, `source:*`; Code → branches shows `factory-data`.

---

## Part 5 — Lanes that need no model (fast, cheap)

Run each from Actions → Run workflow. All should go green.

| # | Workflow | Input | What you should see |
|---|---|---|---|
| 5.1 | factory-reconcile | dry_run: true | Logs "would ..." lines or nothing to do; nothing changes |
| 5.2 | factory-sensors | (none) | Reads recent default-branch runs; opens a `[ci] ... failing` issue only if a non-factory workflow failed in the last 2 hours |
| 5.3 | factory-scan | (none) | Scanners install (watch for a version or checksum error: ISSUES #27), run, write `findings/index.json` on `factory-data`; high/critical findings become `type:vuln` issues |
| 5.4 | factory-report | (none) | A pinned issue "Factory weekly report" with one comment of metrics (most say "can't compute yet") |
| 5.5 | factory-evidence | from/to: today | An artifact `evidence-....zip` with a `manifest.json` |
| 5.6 | factory-onboard | repo: `lijaz-s/factory-ui-eg` | Readiness report in the summary and in `factory-data/onboarding/` |
| 5.7 | factory-pages (Pro) | (none) | Dashboard deployed; URL in the summary |

**Write down:** any red run, and the step that failed.

---

## Part 6 — Prepare for the agent lanes

1. **Hidden-test repo (optional, for the verify lane):** create a private repo `lijaz-s/factory-holdout`, add a file `factory/factory-ui-eg/run.sh`:
   ```bash
   #!/usr/bin/env bash
   # Hidden check: the dashboard README must mention how to run its tests.
   grep -q "node --test" "$APP_DIR/factory-dev/dashboard/README.md" || { echo "FAIL: dashboard_readme_mentions_tests"; exit 1; }
   ```
   Commit it. Install your App on this repo too (App settings → Install → add repository).
2. In `factory-dev/dogfood/factory.yml` add:
   ```yaml
   verify:
     holdout_repo: lijaz-s/factory-holdout
   ```
   Commit and push.

---

## Part 7 — Feature, end to end (lanes: intake → spec → build → review → verify → reconcile)

1. **Open an issue** with the **Feature** form:
   - App: `factory`
   - Problem: "The dashboard README doesn't say how to run its tests locally."
   - How will we know it works: "factory-dev/dashboard/README.md has a 'Run the tests' section with the `node --test` command."
2. **Intake** (factory-intake run, seconds): the issue gets `type:feature` and a stage label, and one status comment from your App.
3. **Spec** (factory-spec, a few minutes): a **draft** PR on `spec/<n>-...` adding files under `specs/`.
   - Read the spec. To regenerate: comment `/factory spec` on the issue.
   - Mark the PR *Ready for review*, then **merge** it.
4. **Build** (factory-build, starts on the spec merge): a **draft** code PR on `factory/<n>-...`.
   - PR body has a **Proof** section (checks, tests, slop-guard).
   - **Review** (factory-review) adds a COMMENT review. It never approves.
   - **Verify** (factory-verify) posts the `factory/verify` check: *success* if the README now mentions `node --test`, *failure* otherwise, *neutral* if you skipped Part 6.
5. **Revise once:** comment on the PR `/factory revise Add one sentence saying the tests need Node 22.` A new commit appears on the same PR.
6. **Merge** the code PR (mark ready first).
7. **Reconcile** (within 10 minutes): the issue moves to `stage:released` and closes (the dogfood app has no staging or release gate).

**Write down:** how long each step took, and whether the spec and code needed edits.

---

## Part 8 — Bug fix (lane: fix, bugfix bundle)

1. Make a small, real bug on purpose in a non-protected file, for example in `factory-dev/dashboard/src/model.js` change a constant used by a test, commit and push. (`never_edit` protects `.github/`, engine actions, bundles and scripts.)
2. Open a **Bug** issue describing the wrong behaviour and how to reproduce it.
3. **Expect:** intake routes it to fixing; factory-fix opens a draft PR whose Proof shows a test that **fails before the fix and passes after**. If it can't reproduce, it stops with `stage:needs-human` and says what it tried.
4. Merge or close it.

---

## Part 9 — Safety switches (lane: stop the line)

1. Settings → Secrets and variables → Actions → **Variables** → New: `FACTORY_STOP` = `testing`.
2. Re-run any factory workflow (for example factory-reconcile). **Expect:** it ends with a notice "The factory is stopped" and does nothing.
3. Delete the variable. Re-run: works again.
4. Paused mode: set `policies.mode: paused` in the dogfood config, push, run factory-sensors: it reads and logs only. Set it back to `shadow`.

---

## Part 10 — Sensors and security fixes (lanes: sensors, sec-fix)

1. **Failed-run sensor:** create a tiny workflow `.github/workflows/demo-fail.yml` that runs `exit 1` on push, push it, then run factory-sensors. **Expect:** a `[ci] demo-fail failing on main ...` issue with `source:sensor`. Because the dogfood app is `open-prs`, intake then starts a fix. Fix it yourself (delete the workflow); the sensor comments "passing again" and closes the issue if no factory PR exists.
2. **Security fix (optional):** if Part 5.3 opened a `type:vuln` issue, watch factory-fix pick the **sec-fix** bundle: the Proof must show the scanner no longer reports the finding.

---

## Part 11 — Dashboard

Pro only (Pages on a private repo). Open the Pages URL. Sign in by pasting a **fine-grained personal access token** (only this repo; read access to Actions, Contents, Issues, Pull requests, Metadata; add write if you want to use the buttons). Check: Board, a work item with its Proof panel, Security, QA, Runs, Activity, Settings, Engine, and the Stop/Resume button.

---

## Part 12 — Optional lanes (need more setup; do later)

| Lane | Needs | How to try |
|---|---|---|
| Release gate | Pro (environments on a private repo) | Add `release: {method: tag, environment: production}` to the dogfood app; create environment `production` with you as required reviewer; finish a feature; Deployments page → Release; approve |
| Runbooks | Pro (environment `production-ops`) | Add an `ops.runbooks` entry pointing at a harmless workflow; run factory-ops with a reason; approve |
| Investigate | Model | Add label `incident` to an issue, or comment `/factory investigate` |
| QA (hidden-test drafts) | Holdout repo from Part 6 | On a merged spec's issue, comment `/factory qa` |
| Jira | Jira Automation | Skip for now |
| Pen test | Juice Shop staging, merged authorization file, PentAGI pins (ISSUES #32), runner | Do on a dedicated test setup, never on real systems |
| Release + upgrades | Tag `v0.1.0` | `release-engine` builds tarballs; `sync-engine` is for client repos |

---

## When something fails

| Symptom | Likely cause | What to do |
|---|---|---|
| "Resource not accessible by integration" (403) | App permission missing, or the new permission not accepted on the installation | Check Part 2; App → Install → accept permissions |
| Token step fails | App not installed on the repo, or `.pem` pasted incompletely | Reinstall; paste the whole key again |
| Claude step: "Could not resolve authentication credentials" | Token expired or not passed | `claude setup-token` again; update the secret |
| Claude step: usage or rate limit | Your plan's limits | Wait for the reset; test one item at a time |
| Intake asks questions | Issue body missing form sections | Use the Feature/Bug form (Part 1.3) |
| Nothing after merging the spec PR | Spec PR didn't change `specs/**`, or merged while draft | Run factory-build by hand with the issue number |
| Every run stops at once | `FACTORY_STOP` is set | Delete the variable |
| Actions minutes ran out | Private repo on Free | Wait for the monthly reset, or make the repo public for the test |

## After the test

- Record each problem as a row in `build/ISSUES.md`; that becomes the fix list.
- Delete the `CLAUDE_CODE_OAUTH_TOKEN` secret when you stop testing.
- The budget check (`budgets.per_run_usd`) may read zero with a subscription token, because usage isn't billed per run.
- Each phase's real pass mark is in `software-factory/docs/PLAN.md`; this guide proves the loops work once.
