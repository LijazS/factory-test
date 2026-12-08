# Test the factory: step by step

- **Repo:** `LijazS/factory-test`
- **Model:** your Claude subscription (no API key)
- **Stuck or red?** Tell Claude "check".

---

## Step 1: Make the repo public

1. Repo → **Settings** → **General**.
2. Scroll down to **Danger Zone** → **Change visibility** → **Public**.

Public repos get free Actions minutes, Pages and environments. Don't put secrets or private code in issues.

## Step 2: Repo settings

1. **Settings** → **Actions** → **General**.
2. **Actions permissions:** pick *Allow all actions and reusable workflows*.
3. **Workflow permissions:** pick *Read repository contents*.
4. Tick **Allow GitHub Actions to create and approve pull requests**.
5. Click **Save**.
6. **Settings** → **Pages**.
7. **Source:** pick *GitHub Actions*.

## Step 3: Add the issue forms

On your PC, in the repo folder:

```
mkdir .github\ISSUE_TEMPLATE
copy factory-dev\template\.github\ISSUE_TEMPLATE\* .github\ISSUE_TEMPLATE\
git add .github/ISSUE_TEMPLATE
git commit -m "Issue forms"
git push origin main
```

**Check:** Issues → New issue shows **Feature** and **Bug**.

## Step 4: Create the GitHub App

1. Your profile picture → **Settings** → **Developer settings** → **GitHub Apps** → **New GitHub App**.
2. Fill in:
   - **Name:** `lijazs-factory`
   - **Homepage URL:** `https://github.com/LijazS/factory-test`
   - **Webhook:** untick **Active**
3. Set these **Repository permissions** (leave the rest at *No access*):

| Permission | Set to |
|---|---|
| Actions | Read and write |
| Checks | Read and write |
| Contents | Read and write |
| Issues | Read and write |
| Pages | Read and write |
| Pull requests | Read and write |
| Variables | Read and write |
| Workflows | Read and write |
| Code scanning alerts | Read-only |
| Dependabot alerts | Read-only |
| Metadata | Read-only (set automatically) |

4. **Where can this GitHub App be installed?** *Only on this account*.
5. Click **Create GitHub App**.
6. Copy the **App ID** shown at the top.
7. Scroll down → **Generate a private key**. A `.pem` file downloads.
8. Left menu → **Install App** → **Install**.
9. Pick **Only select repositories** → `factory-test` → **Install**.

## Step 5: Get your Claude token

In a terminal on your PC:

```
claude setup-token
```

Copy the token it prints (starts with `sk-ant-oat01-`).

## Step 6: Add 3 secrets

1. Repo → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**.
2. Add each one:

| Name | Value |
|---|---|
| `FACTORY_APP_ID` | App ID from Step 4 |
| `FACTORY_APP_PRIVATE_KEY` | Open the `.pem` in Notepad, copy everything |
| `CLAUDE_CODE_OAUTH_TOKEN` | Token from Step 5 |

## Step 7: Run setup

1. **Actions** → **factory-setup** → **Run workflow** → mode **check** → **Run**.
2. Open the run → **Summary**. You'll see a table.
   - These must be **ok**: the 3 secrets and the App token.
   - These **warnings** are fine: dashboard domain, specs ruleset.
3. Run it again with mode **apply**.

**Check:**
- **Issues** → **Labels** shows `stage:…` and `type:…` labels.
- Branches list shows `factory-data`.

## Step 8: Quick tests (no AI used)

Run each one: **Actions** → workflow → **Run workflow**. Each should turn green.

| Run | What you should see |
|---|---|
| factory-reconcile (dry_run: true) | Green, nothing changes |
| factory-sensors | Green |
| factory-scan | Green. May open `type:vuln` issues |
| factory-report | A pinned issue "Factory weekly report" |
| factory-pages | Dashboard link in the run summary |

If one goes red, stop and say "check".

## Step 9: Feature test (uses AI)

1. **Issues** → **New issue** → **Feature**:
   - **App:** `factory`
   - **Problem:** `The dashboard README doesn't say how to run its tests.`
   - **How will we know it works:** `factory-dev/dashboard/README.md has a "Run the tests" section with the node --test command.`
2. Submit. Wait about 1 minute.
   - **Expect:** labels appear on the issue, plus a comment from your App.
3. Wait a few minutes.
   - **Expect:** a **draft PR** named "Spec: …".
4. Open the spec PR. Read it.
   - If it's bad: comment `/factory spec` on the issue to redo it.
5. On the spec PR, click **Ready for review**, then **Merge**.
6. Wait a few minutes.
   - **Expect:** a second **draft PR** with the code change, containing a **Proof** section.
   - **Expect:** a review comment from the second AI.
7. **Try a revision:** on the code PR, comment:
   ```
   /factory revise Add one line saying the tests need Node 22.
   ```
   - **Expect:** a new commit on the same PR.
8. Click **Ready for review**, then **Merge**.
9. Wait up to 10 minutes.
   - **Expect:** the issue closes and shows `stage:released`.

## Step 10: Bug test (uses AI)

1. **Issues** → **New issue** → **Bug**:
   - **App:** `factory`
   - Describe a small, real bug, with steps to reproduce it.
2. **Expect:** a draft fix PR whose **Proof** shows a test that fails before the fix and passes after.
   - Or `stage:needs-human` with a note, if it couldn't reproduce the bug.
3. Merge it or close it.

## Step 11: Stop switch

1. **Settings** → **Secrets and variables** → **Actions** → **Variables** tab → **New repository variable**.
2. Name `FACTORY_STOP`, value `testing`.
3. Run **factory-reconcile**.
   - **Expect:** it ends at once with "The factory is stopped".
4. Delete the variable.

## Step 12: Sensor test

1. Create `.github/workflows/demo-fail.yml` containing:
   ```yaml
   name: demo-fail
   on: push
   jobs:
     fail:
       runs-on: ubuntu-latest
       steps:
         - run: exit 1
   ```
2. Commit and push.
3. Run **factory-sensors**.
   - **Expect:** an issue "[ci] demo-fail failing on main …".
4. Delete `demo-fail.yml`, commit, push.

## Step 13: Dashboard

1. Open the link from the factory-pages run.
2. Create a token: **Settings** → **Developer settings** → **Fine-grained tokens** → **Generate**.
   - **Repository access:** only `factory-test`.
   - **Permissions:** Actions, Contents, Issues, Pull requests: *Read and write*.
3. Paste the token into the dashboard.
4. Click through: **Board**, a work item, **Security**, **Runs**, **Activity**.

---

## If something fails

| You see | Do this |
|---|---|
| "Resource not accessible by integration" | Check the App permissions in Step 4. Go to App → **Install** → accept the new permissions. |
| App token step fails | Reinstall the App on `factory-test`. Paste the `.pem` again. |
| "Could not resolve authentication credentials" | Run `claude setup-token` again and update the secret. |
| Usage limit | Wait for your Claude plan to reset. |
| Nothing happens after merging the spec PR | **Actions** → **factory-build** → **Run workflow** with the issue number. |
| Everything stops instantly | Delete the `FACTORY_STOP` variable. |
| Anything else red | Tell Claude "check". |

## Later (optional)

- **Hidden tests:**
  1. Create a private repo `LijazS/factory-holdout` with `factory/factory-test/run.sh`.
  2. Install the App on it.
  3. Add `verify: { holdout_repo: LijazS/factory-holdout }` to `factory-dev/dogfood/factory.yml`.
- **Release gate:** create an environment `production` with you as reviewer, then add a `release:` block to the dogfood app.
- **Pen test:** needs a Juice Shop test server and an approved authorization file. Do this last.
