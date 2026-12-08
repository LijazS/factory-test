# Test the factory on a personal GitHub account

A first end-to-end test on a free personal account, using a Claude subscription instead of an API key. About an hour of setup, then you watch it work.

**What you test:** the factory building itself (the dogfood setup in `factory-dev/dogfood/factory.yml`). One feature request goes issue → spec PR → code PR, and the scheduled jobs run.
**What you skip for now:** Jira, Slack, pen testing, releases and runbooks, the custom dashboard domain.

---

## 0. What you need

| Item | Where it comes from | Cost |
|---|---|---|
| GitHub personal account | You have it (`lijaz-s`) | Free |
| Public repo `lijaz-s/factory-ui-eg` | Already pushed | Free Actions minutes on public repos |
| Your own GitHub App | You create it in step 2 | Free |
| Claude subscription token | `claude setup-token` (Pro, Max, Team or Enterprise) | Uses your plan's limits |

Things to know first:
- **Public means visible.** Issues, specs, PRs and the factory's comments are readable by anyone. Don't put secrets or private code in test issues.
- **Shadow mode is on** (`policies.mode: shadow`): every PR the factory opens is a draft, and nothing merges unless you merge it.
- **The subscription token is for your own testing.** It is tied to your account; clients use an API key.
- **Expect fixes.** None of the workflows have run on GitHub yet, so the first runs will find mistakes. That is the point of this test.

---

## 1. Repo settings

1. **Make the repo public:** Settings → General → Danger zone → Change visibility → Public.
2. **Allow Actions:** Settings → Actions → General.
   - Actions permissions: *Allow all actions and reusable workflows*.
   - Workflow permissions: *Read and write permissions*.
   - Tick *Allow GitHub Actions to create and approve pull requests*.
3. **Pages:** Settings → Pages → Build and deployment → Source: *GitHub Actions*.
4. **Issue forms:** copy `factory-dev/template/.github/ISSUE_TEMPLATE/` to `.github/ISSUE_TEMPLATE/` in the repo root, commit and push. Intake reads the `### ...` sections these forms produce.

## 2. Create your GitHub App

Settings (your profile, not the repo) → Developer settings → GitHub Apps → **New GitHub App**.

| Field | Value |
|---|---|
| Name | `lijaz-factory` (any unique name) |
| Homepage URL | `https://github.com/lijaz-s/factory-ui-eg` |
| Webhook | **Untick Active** (the factory doesn't use webhooks) |
| Where can it be installed | Only on this account |

**Repository permissions** (from `factory-dev/github-app/permissions.md`):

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
| Code scanning alerts (security events) | Read-only |
| Dependabot alerts | Read-only |

Then:
1. Click **Create GitHub App**. Note the **App ID** at the top.
2. Scroll down → **Generate a private key**. A `.pem` file downloads. Keep it safe.
3. Left menu → **Install App** → install on your account → *Only select repositories* → `factory-ui-eg`.

## 3. Get the Claude subscription token

On your PC, in a terminal where Claude Code is installed and you're logged in:

```
claude setup-token
```

Copy the token it prints (starts with `sk-ant-oat01-`).

## 4. Add the secrets

Repo → Settings → Secrets and variables → Actions → **New repository secret**:

| Name | Value |
|---|---|
| `FACTORY_APP_ID` | The App ID from step 2 |
| `FACTORY_APP_PRIVATE_KEY` | The whole contents of the `.pem` file, including the BEGIN/END lines |
| `CLAUDE_CODE_OAUTH_TOKEN` | The token from step 3 |

Leave `ANTHROPIC_API_KEY` unset. The engine uses whichever of the two is present.

## 5. Run setup

Actions tab → **factory-setup** → Run workflow → mode `check` first.
- Open the run's summary: a table of items with ok / warn / fail and how to fix each.
- Expected warnings: the dashboard on a `github.io` address, and the specs branch rule (needs `FACTORY_SETUP_TOKEN` or a manual step). Both are fine for this test.

Then run it again with mode **`apply`**. It creates the labels, the `factory-data` branch and turns on Pages.

## 6. Smoke tests that need no model

Run each from the Actions tab (Run workflow) and check it goes green:

| Workflow | Input | What you should see |
|---|---|---|
| factory-reconcile | dry_run: true | Logs "would ..." lines or nothing to do; no changes |
| factory-scan | (none) | Scanners install and run; findings (if any) in `factory-data/findings/index.json` and `type:vuln` issues for high/critical |
| factory-report | (none) | A pinned issue "Factory weekly report" with a comment |
| factory-pages | (none) | Dashboard deployed; the URL is in the run summary |

The scheduled ones (reconcile every 10 minutes, sensors hourly, scan nightly) also start running by themselves after the push.

## 7. The real test: one feature, end to end

1. **Open an issue** with the Feature form. Keep it small and safe, for example:
   - App: `factory`
   - Problem: "The dashboard README doesn't say how to run its tests locally."
   - How will we know it works: "factory-dev/dashboard/README.md has a 'Run the tests' section with the node --test command."
2. **Intake** (factory-intake run): the issue gets `type:feature`, `stage:...` labels and one status comment from your App.
3. **Spec** (factory-spec run, dispatched by intake): a **draft** spec PR on branch `spec/<n>-...` with files under `specs/`.
   - Read it. Comment `/factory spec` on the issue to regenerate if it's poor.
   - Mark it *Ready for review*, then merge it.
4. **Build** (factory-build run, starts when the spec PR merges): a **draft** code PR on branch `factory/<n>-...`.
   - The PR body has a **Proof** section (checks, tests).
   - **Review** (factory-review) adds a COMMENT review from the second model.
   - **Verify** (factory-verify) posts the `factory/verify` check as *neutral* ("no hidden tests") because you have no holdout repo yet.
5. **You decide:** comment `/factory revise <what to change>` on the PR to get a revision, or mark it ready and merge it.
6. **Reconcile** (within 10 minutes of the merge): the item moves to `released` and the issue closes, because the dogfood app has no `version_url` and no release gate.

Optional second test: open a **Bug** issue (for example a deliberately wrong statement in a README). The fix flow has to show a test that fails before the fix and passes after; if it can't reproduce, it stops and asks you.

## 8. Try the safety switches

- **Stop the line:** Settings → Secrets and variables → Actions → Variables → add `FACTORY_STOP` = `testing`. Re-run any factory workflow: it ends with a notice and does nothing. Delete the variable to resume.
- **Pause:** set `policies.mode: paused` in `factory-dev/dogfood/factory.yml`: the factory reads but writes nothing.

## 9. Dashboard

Open the Pages URL from step 6. Sign in by pasting a **fine-grained personal access token** (Settings → Developer settings → Personal access tokens → Fine-grained, only this repo, read access to Actions/Contents/Issues/Pull requests/Metadata; add write if you want to use the buttons). The "Sign in with GitHub" button needs the sign-in helper deployed, which you can skip for now.

---

## When something fails

| Symptom | Likely cause | What to do |
|---|---|---|
| Workflow won't start: "workflow is not valid" | A YAML or expression mistake (the workflows were never linted) | Open the run, read the error line, fix or tell Claude the message |
| "Resource not accessible by integration" (403) | A permission missing on the App or the job | Check the App permissions table above; accept new permissions on the installation page |
| Token step fails | App not installed on the repo, or the private key pasted incompletely | Reinstall the App; paste the whole `.pem` again |
| Claude step: "Could not resolve authentication credentials" | Token missing, expired or not passed through | Re-run `claude setup-token` and update the secret |
| Intake asks questions instead of moving on | Issue body missing the form sections | Use the Feature form from step 1.4 |
| Nothing happens after merging the spec PR | Spec PR didn't touch `specs/**`, or was merged as draft | Check the PR's files; run factory-build by hand with the issue number |
| Every run stops immediately | `FACTORY_STOP` is set | Delete the variable |

Write down each problem you hit in `build/ISSUES.md` (one row each). That list becomes the fix plan for the next session.

## After the test

- Delete or revoke the `CLAUDE_CODE_OAUTH_TOKEN` secret when you're done if you won't keep testing.
- The cost check (`budgets.per_run_usd`) may read zero with a subscription token, because usage isn't billed per run.
- The pass mark for each phase's real exit test is in `software-factory/docs/PLAN.md`; this guide only proves the loop works.
