# Dashboard (GitHub Pages)

The dashboard is the factory's control room. **Every action in the factory can be done from it** — setup, intake, specs, builds, reviews, merges, scans, pen tests, fixes, releases, settings, upgrades and reports. Nobody has to open GitHub, Jira or a terminal for day-to-day work.

It is still a static site on GitHub Pages: no backend, no database. It talks straight to the GitHub API with the signed-in person's own permissions, so GitHub stays the single source of truth and the single place permissions are enforced.

> Everything here also works without the dashboard (issues, PR reviews, environment approvals, `/factory` comments). The dashboard is the friendly front door, not a dependency.

---

## 0. How you use it — a walkthrough

**One idea to hold on to:** there is one GitHub App per client (for example *Acme Factory*), and it is used in two ways.

| | Acts as | Used for | Where the credential lives |
|---|---|---|---|
| **You, through the App** | The signed-in person | Everything you click in the dashboard: requests, approvals, merges, releases, settings | A short-lived sign-in token in your browser tab |
| **The App itself** | "Acme Factory[bot]" | Everything the agents do: writing specs and code, opening PRs, scanning, pen testing | The App's private key, kept in the factory repo's secrets, used only inside workflows |

Your clicks are recorded as **you** ("jane via Acme Factory"). The agents' work is recorded as **the App**. You can only do what you are already allowed to do in GitHub, and only in repos the App is installed on.

```mermaid
flowchart LR
    subgraph Browser["Your browser"]
        P["Dashboard on GitHub Pages"]
    end
    subgraph GH["GitHub"]
        API["GitHub API"]
        WF["Factory workflows"]
        REPOS["Factory repo + app repos"]
    end
    H["Sign-in helper<br/>(tiny function in client's cloud)"]
    P -->|"1. Sign in with Acme Factory"| H
    H -->|"2. your user token (8 h)"| P
    P -->|"3. your clicks, as you"| API
    API --> REPOS
    API -->|"4. 'run this stage'"| WF
    WF -->|"5. agent work, as the App"| REPOS
```

### 0.1 First time (one admin, about an hour)

1. Open the dashboard, e.g. `https://acme.github.io/acme-factory`. It sees nothing is set up and opens the **setup wizard**.
2. Paste a **temporary setup token** (a fine-grained token that expires in one day). It is needed only because the App does not exist yet; the wizard throws it away at the end.
3. Click **Create factory App** → GitHub shows the App's name and permissions → click **Create**. You land back on the dashboard, which saves the App's keys as encrypted secrets.
4. Click **Install** → on GitHub, pick the factory repo and the app repos → back to the dashboard.
5. Click **Deploy sign-in helper** → a workflow deploys the small sign-in function into your cloud (AWS Lambda by default).
6. Choose the AI model (Bedrock / Vertex / API key), click **Run setup**, review the generated `factory.yml`, add your spec approvers, release approvers and security team, choose **Shadow mode** for week one.
7. Click **Finish** → the wizard deletes the setup token from your browser and signs you in again with **Sign in with Acme Factory**. Revoke the setup token on GitHub (the wizard links to it).

### 0.2 Every day (everyone)

1. Open the dashboard → **Sign in with Acme Factory**. The first time, GitHub asks "Authorize Acme Factory?" — click **Authorize**. After that, sign-in is one click.
2. You see the board and **My inbox**: only the things waiting for you.

### 0.3 A feature, end to end

| Step | Who | What they click | What happens behind it |
|---|---|---|---|
| 1 | Product manager | **New request** → fills the form → **Submit** | An issue is created *as the PM*; intake starts automatically |
| 2 | — | — | The App's agents classify it and write a spec; a spec PR appears; the card moves to *Spec review* |
| 3 | Tech lead | Opens the card → **Spec** tab → comments, or **Request changes & regenerate** | Review posted *as the lead*; the spec workflow reruns with the comments |
| 4 | Tech lead | **Approve & merge spec** (Gate 1) | Approval and merge *as the lead*; GitHub checks they are a code owner; the build starts |
| 5 | — | — | The App's agents write code and tests and open a PR in each affected repo |
| 6 | Engineer | **Code review** tab → reads the diff and the slop-guard report → **Request revision** or **Approve & merge** (Gate 2) | Review and merge *as the engineer*; branch protection still applies |
| 7 | — | — | The app's own CI deploys to staging; the factory scans and pen-tests it; findings become new cards |
| 8 | Security | **Security** tab → triage findings → **Send to fix** | Fix work runs *as the App*; fixes come back for review like step 6 |
| 9 | Release manager | **Releases** → **Create release** → **Approve deployment** (Gate 3) | Approval *as the release manager*; the app's pipeline deploys to production |
| 10 | Anyone | **Metrics** | Weekly merge rate, rework, time to fix, cost |

Bugs and security findings skip steps 2–4 and start at a fix with a reproducing test; everything after that is the same.

---

## 1. Design rules

1. **Static only.** Built once in the engine (`ui/`), deployed to each factory repo's Pages. No server, no database.
2. **GitHub decides permissions.** The UI hides buttons a person cannot use, but GitHub enforces every rule (branch protection, CODEOWNERS, environment reviewers). The UI never bypasses anything.
3. **Human decisions use the human's token; machine work uses workflows.**
   - Approving a spec, approving or merging a PR, approving a release → done with the signed-in person's token, so GitHub's audit trail shows *who* decided.
   - Generating a spec, building code, scanning, pen testing → the UI dispatches a factory workflow, which does the work with the factory's GitHub App token.
4. **No client data in the site.** The deployed files are just the app. All data is fetched at runtime with the person's token. A publicly reachable site therefore exposes nothing.
5. **Untrusted content is rendered safely.** Issue text, specs, PR bodies and findings can contain hostile content (prompt injection, script tags). Everything is sanitised before display.
6. **Works on a phone.** Approvals are often done on the go; every screen is responsive.

---

## 2. Where it lives and how it is deployed

```mermaid
flowchart LR
    subgraph Engine["factory-engine (mirror in client org)"]
        SRC["ui/ source<br/>(Vite + React + TypeScript)"]
        BLD["release asset<br/>dashboard-vX.Y.Z.zip"]
        SRC -->|"engine CI builds"| BLD
    end
    subgraph Factory["acme-factory repo"]
        WF["factory-pages.yml"]
        CFG["dashboard section<br/>in factory.yml"]
        PG["GitHub Pages site<br/>acme.github.io/acme-factory"]
    end
    BLD -->|"downloaded by"| WF
    CFG -->|"baked in as config.json"| WF
    WF -->|"deploy"| PG
    U["People's browsers"] --> PG
    U -->|"REST + GraphQL<br/>with their own token"| API["api.github.com"]
```

- `factory-pages.yml` runs when the engine version or the `dashboard` section of `factory.yml` changes. It downloads the prebuilt dashboard for that engine version, writes a small `config.json` (owner, factory repo name, the App's **client ID** and the **sign-in helper URL** — both public values, **no secrets**) and deploys to Pages.
- One dashboard per factory repo. A person with access to several factories can switch between them from the header (the list is stored in their browser).
- Pages for a private repo needs a paid GitHub plan. Restricting *who can open the site* needs GitHub Enterprise Cloud; elsewhere the site is reachable but empty without a valid token (rule 4).

---

## 3. Signing in — "Sign in with your factory App"

The dashboard signs people in with the **same GitHub App** the factory already uses. GitHub calls this a *user access token*: it lets the App act **on behalf of the person**, limited to what both the App and the person are allowed to do.

### 3.1 The sign-in flow

```mermaid
sequenceDiagram
    actor U as Person
    participant P as Dashboard (Pages)
    participant GH as github.com
    participant H as Sign-in helper
    participant API as api.github.com

    U->>P: Click "Sign in with Acme Factory"
    P->>P: Create random state, keep it in sessionStorage
    P->>GH: Redirect to /login/oauth/authorize (App client_id, state)
    GH-->>U: First time only: "Authorize Acme Factory?"
    U->>GH: Authorize
    GH->>P: Redirect back with code + state
    P->>P: Check state matches
    P->>H: POST /token with code
    H->>GH: Exchange code (client_id + client_secret)
    GH-->>H: user token (8 h) + refresh token
    H-->>P: tokens
    P->>API: GET /user, permissions, teams
    P-->>U: Board + My inbox
```

- **Why a helper:** turning the code into a token needs the App's *client secret*, which a public web page cannot keep, and GitHub's login endpoints do not accept calls from browser pages. The helper is a ~40-line function ([examples/auth-helper/handler.mjs](../examples/auth-helper/handler.mjs)) in the client's own cloud. It holds only the client secret, accepts requests only from the dashboard's address, stores nothing and never sees repository data.
- **Token lifetime:** user tokens last 8 hours. By default the dashboard keeps only that token, in `sessionStorage`, and asks you to sign in again when it expires — one click, because GitHub remembers your authorisation. Optional **Stay signed in on this device** keeps the refresh token in `localStorage` and renews silently through the helper's `/refresh` (convenient, but anyone with access to that browser profile could reuse it — leave it off on shared machines).
- **Sign out** clears the browser and calls GitHub to revoke the token.
- **Backup sign-in:** pasting a fine-grained personal token still works (Settings → *Advanced*), for break-glass access when the helper is down.
- **Worth testing in Phase 0:** GitHub has been adding newer login options (e.g. PKCE). If a future option allows the code exchange from a browser without a secret, the helper can be removed; the design does not depend on it.

### 3.2 What a signed-in person can do

A user token can do **only what both allow**:

- the **App's permissions** (the ceiling for everyone), and
- the **person's own GitHub access** (their repo roles, teams, environment reviewer status),
- in **repos the App is installed on**.

So there are no special dashboard roles to manage. Roles come from GitHub:

| Role | Comes from | Can do in the dashboard |
|---|---|---|
| Viewer | Read on the factory repo | See everything they can read |
| Requester | Triage on the factory repo | New requests, comments, answer factory questions |
| Spec approver | Member of the app's CODEOWNERS team | Approve and merge spec PRs (Gate 1) |
| Engineer | Write on an app repo | Review, request revisions, merge app PRs (Gate 2) |
| Security | Member of the security team | Run scans and pen tests, triage findings, manage pen-test authorisation |
| Release manager | Required reviewer on environment `production` | Approve production deployments (Gate 3) |
| Factory admin | Admin on the factory repo | Settings, secrets, people & roles, engine updates |

On sign-in the dashboard reads `GET /user`, the person's permission on the factory repo and each app repo, their team memberships, and the `production` environment's reviewers, and builds a **capability map** (`canApproveSpec(app)`, `canMerge(repo)`, `canRelease`, `canAdmin`, …) that decides which buttons appear. GitHub still enforces everything; if it refuses, the dashboard shows GitHub's reason in plain words.

### 3.3 Two tokens, two jobs

| | User token (dashboard) | Installation token (workflows) |
|---|---|---|
| Acts as | The person, "via Acme Factory" | "Acme Factory[bot]" |
| Created by | Sign-in helper exchange | `actions/create-github-app-token` inside a workflow job |
| Lifetime | 8 hours | 1 hour |
| Permissions | App permissions ∩ person's access | **Narrowed per job** to the minimum (e.g. contents + pull requests + issues on listed repos only) |
| Used for | Human decisions and settings | Agent work |

Because the dashboard needs admin powers for admins (secrets, environments, Pages, branch protection), the App itself holds those permissions. Workflows therefore always request **narrowed** installation tokens (`permission-*` inputs), so an agent job never carries admin powers. Admin powers are only ever used by a signed-in admin.

---

## 4. Screen map

```mermaid
flowchart TB
    LOGIN["Sign in"] --> HOME["Home<br/>board + my inbox"]
    SETUP["Setup wizard<br/>(first run / admins)"] --> HOME
    HOME --> NEW["New request"]
    HOME --> ITEM["Work item"]
    ITEM --> T1["Overview"]
    ITEM --> T2["Spec review"]
    ITEM --> T3["Code review"]
    ITEM --> T4["Verify & findings"]
    ITEM --> T5["Runs & logs"]
    ITEM --> T6["Timeline / audit"]
    HOME --> SEC["Security<br/>findings · scans · pen tests"]
    HOME --> REL["Releases"]
    HOME --> RUNS["All runs"]
    HOME --> MET["Metrics & reports"]
    HOME --> SET["Settings"]
    SET --> S1["Apps & repos"]
    SET --> S2["Bundles"]
    SET --> S3["Policies & budgets"]
    SET --> S4["Model provider"]
    SET --> S5["Runners"]
    SET --> S6["Intake (Jira)"]
    SET --> S7["Secrets"]
    SET --> S8["Engine updates"]
    SET --> S9["People & roles"]
```

---

## 5. Screens in detail

Each screen lists what it shows, what you can do, and exactly how each action is carried out. All calls use the signed-in person's **user token** (§3) unless stated otherwise. "Dispatch X" means `POST /repos/{owner}/{factory}/actions/workflows/X/dispatches` with the given inputs.

### 5.1 Setup wizard

Shown when the factory is not fully set up; admins can reopen it from Settings.

```mermaid
flowchart TB
    A["Open dashboard<br/>(nothing set up)"] --> B["Paste temporary setup token<br/>(expires in 1 day)"]
    B --> C["Create factory App<br/>GitHub manifest page → Create"]
    C --> D["Wizard saves App ID, private key,<br/>client ID + secret as encrypted secrets"]
    D --> E["Install App<br/>pick factory repo + app repos on GitHub"]
    E --> F["Deploy sign-in helper<br/>(workflow → AWS Lambda / Cloudflare Worker)"]
    F --> G["Model provider · Run setup ·<br/>review factory.yml · people & roles · shadow mode"]
    G --> H["Finish: drop setup token,<br/>Sign in with the App"]
    H --> I["Revoke setup token on GitHub"]
```

| Step | What the person does | How |
|---|---|---|
| 1. Setup token | Creates a fine-grained token (admin on the factory repo, 1-day expiry) from a pre-filled link and pastes it | Kept only in `sessionStorage`; used only during the wizard because the App does not exist yet |
| 2. Create App | Clicks **Create factory App** | The page posts our App manifest to `github.com/organizations/{org}/settings/apps/new`; the manifest's callback points at this dashboard; GitHub returns a one-time code |
| 3. Save App credentials | Automatic | Browser exchanges the code (`POST /app-manifests/{code}/conversions`) for App ID, private key, client ID and client secret; encrypts each with the repo's public key (libsodium sealed box) and saves them as Actions secrets. Nothing is kept in the browser. Fallback if GitHub blocks the browser call: download the key from the App's settings page and drop it into the wizard |
| 4. Install App | Clicks **Install**, picks repos on GitHub | Link to the App's install page; wizard waits until the installation appears |
| 5. Sign-in helper | Picks AWS (default) or Cloudflare, clicks **Deploy** | Dispatch `factory-auth-helper`: deploys the helper with the client secret and the dashboard's address, using the AWS role (OIDC) or a Cloudflare token; writes the helper URL into `factory.yml` |
| 6. Model provider | Picks Bedrock / Vertex / API key | Secrets encrypted as above; non-secret values go into `factory.yml` |
| 7. Run setup | Clicks **Run setup** | Dispatch `factory-setup` → labels, issue templates, branch protection on `specs/**`, environment `production`, engine mirror sync, draft `factory.yml` PR |
| 8. Review config | Edits the draft `factory.yml` in a form | Settings editor (5.12) commits to the setup PR |
| 9. People & roles | Picks spec approver teams per app, release reviewers, security team | Writes `CODEOWNERS`, sets environment reviewers |
| 10. Runners (optional) | Copies the runner registration command or launches the AWS template | Registration token endpoint + CloudFormation link |
| 11. Jira (optional) | Copies the automation rule JSON | Generated from config |
| 12. Mode | Chooses **Shadow** for week one | `policies.mode` in the setup PR |
| 13. Finish | Clicks **Finish** | Merges the setup PR, redeploys Pages with the helper URL, clears the setup token, signs the admin in with the App, and links to the token's revoke page |

### 5.2 Home

**Shows:**

- **Board** — columns per stage (Intake, Spec drafting, Spec review, Building, Code review, Deploying, Verifying, Ready to release, Released) with cards; filters by app, type, tier, assignee, age.
- **My inbox** — only what needs *me*: specs I can approve, PRs I own, releases I can approve, items I asked about, `needs-human` questions addressed to me.
- **Health strip** — open high/critical findings, items stuck > 24h, this month's spend vs budget, factory mode (shadow / live / paused).

**Actions:** open any item; quick-approve from the inbox (opens a confirm sheet with the diff/spec summary first); **Refresh** (dispatch `factory-reconcile`).

**Data:** one GraphQL query for open factory issues with labels + status comment, cached and refreshed every 30–60 s with conditional requests.

### 5.3 New request

A form generated from the factory repo's issue templates (feature, bug, chore), plus:

- **App** picker (from `factory.yml`), **priority**, attachments (logs, screenshots — uploaded as issue attachments via a link to GitHub, since the API cannot upload images; or pasted as text),
- **Import from Jira**: paste a Jira key → shows it, then dispatches `factory-intake` with the key (the workflow reads Jira with its own token),
- **Import pen-test report**: upload a CSV/JSON/PDF → committed to `intake/reports/` on a branch and dispatched to the intake bundle, which splits it into findings.

**How:** `POST /repos/{o}/{factory}/issues` with the template body and labels. The `issues: opened` event starts intake automatically. The new card appears in *Intake* and updates live.

### 5.4 Work item — Overview tab

**Shows:** request (original text and the cleaned-up problem statement side by side), type, app, tier, current stage with a progress bar across the lifecycle, linked spec PR, app PRs, findings, cost so far, and any open question from the factory.

**Actions:**

| Action | Who | How |
|---|---|---|
| Answer a factory question | Requester / lead | Comment on the issue; then **Continue** = dispatch the waiting stage |
| Change tier | Lead | Edit `tier:*` label (`PUT .../issues/{n}/labels`) + dispatch `factory-spec` if a spec is now needed |
| Change app / repos | Lead | Edit metadata via dispatch `factory-intake` with overrides (the workflow is the single writer of metadata) |
| Assign / watch | Anyone with triage | `POST .../issues/{n}/assignees`; watch is stored locally |
| Pause / resume | Lead | Add/remove `stage:paused`; workflows exit early when present |
| Cancel | Lead | Cancel active runs (`POST .../actions/runs/{id}/cancel`), close issue as not planned |
| Retry stage | Lead | Dispatch the stage workflow with `retry: true` |

### 5.5 Work item — Spec review tab (Gate 1)

**Shows:** rendered `spec.md` (Markdown + Mermaid diagrams), `slices.json` as a visual checklist with repo and dependency arrows, affected repos, open questions highlighted, version history (each regeneration is a commit; side-by-side diff between versions), review status and required approvers.

**Actions:**

| Action | Who | How |
|---|---|---|
| Generate / regenerate spec | Lead | Dispatch `factory-spec` (`issue_number`, optional `guidance` text) |
| Comment on a line | Anyone with access | `POST /repos/{o}/{factory}/pulls/{n}/comments` on that line of `spec.md` |
| Edit the spec directly | Lead | In-page editor → commit to the spec branch (`PUT /repos/{o}/{r}/contents/{path}` with the branch) |
| Request changes + regenerate | Lead | Submit review `REQUEST_CHANGES` (`POST .../pulls/{n}/reviews`), then dispatch `factory-spec` with "use review comments" |
| Edit slices | Lead | Drag to reorder / split / merge slices → commit `slices.json` |
| **Approve & merge** | CODEOWNER for that app | Submit review `APPROVE`, then merge (`PUT .../pulls/{n}/merge`). Branch protection enforces the approver. The merge event starts `build` |
| Reject | Lead | Close PR + label item `stage:rejected` with a reason |

### 5.6 Work item — Code review tab (Gate 2)

One panel per app repo PR (microservices show several side by side).

**Shows:** PR title and description, slice coverage (which acceptance criteria each PR satisfies), CI check status, **slop-guard** report with inline annotations, file-by-file diff, sibling PRs, reviewers and required approvals, cost and turns used.

**Actions:**

| Action | Who | How |
|---|---|---|
| Comment on a diff line | Engineer | `POST /repos/{o}/{app}/pulls/{n}/comments` |
| Request a revision | Engineer | Submit `REQUEST_CHANGES` review, then dispatch `factory-build` with `mode: revise` (the dev bundle reads the comments) |
| Approve | Code owner | `POST /repos/{o}/{app}/pulls/{n}/reviews` with `APPROVE` |
| **Merge** | Engineer with merge rights | `PUT /repos/{o}/{app}/pulls/{n}/merge` (method from repo settings). Branch protection and required checks still apply. "Merge all" merges sibling PRs in dependency order and stops at the first one GitHub refuses |
| Re-run failed checks | Engineer | `POST /repos/{o}/{app}/actions/runs/{id}/rerun-failed-jobs` |
| Take over | Engineer | Shows the branch name and a "check out locally" command; marks item `needs-human` so the factory stops pushing |
| Convert draft → ready | Engineer | GraphQL `markPullRequestReadyForReview` |

### 5.7 Work item — Verify & findings tab

**Shows:** which version is on staging per repo (from `version_url`, fetched by the reconciler and stored in metadata — the browser does not call staging directly), scan results for this change, pen-test results for this change, findings linked to this item with severity and status, "ready to release" checklist.

**Actions:**

| Action | Who | How |
|---|---|---|
| Re-run verify | Security / lead | Dispatch `factory-verify` (`issue_number`) |
| Run targeted pen test | Security | Dispatch `factory-verify` with `pentest: targeted`; refused by the workflow without a valid authorization |
| Mark finding false positive | Security | Comment with reason + label `finding:false-positive`; future scans suppress that fingerprint |
| Accept risk | Security lead | Label `finding:risk-accepted` with expiry date in comment; shown in audit |
| Send to fix | Security | Dispatch `factory-fix` for that finding |
| Override "blocking" | Security lead | Label `verify:override` with reason; release checklist shows the override |

### 5.8 Work item — Runs & logs tab

**Shows:** every workflow run for this item (stage, status, duration, cost, model used), the bundle's `result.json` summary, artifacts list (spec drafts, test reports, PoC evidence, pen-test logs).

**Actions:** cancel run, re-run, re-run failed jobs, download artifact (`GET .../actions/artifacts/{id}/zip` — opens GitHub's signed download link), open the full log on GitHub.

### 5.9 Work item — Timeline / audit tab

A single chronological list built from issue events, PR reviews, merges, deployments and runs: *who* did *what*, *when*, with links. Export as CSV or Markdown for auditors.

### 5.10 Security

Four sub-views:

1. **Findings** — all open findings across apps; severity, age, status (new / fixing / fixed-pending-deploy / verified closed / false positive / risk accepted), owner repo, SLA countdown. Bulk actions: send to fix, assign, mark false positive.
2. **Scans** — last scan per repo and scanner, trend of findings over time. **Run scan now** (all, one app, one repo) = dispatch `factory-verify` with `scope`.
3. **Pen tests** — authorization status (valid / expiring / missing, with targets and window), past runs with reports, **Start pen test** (targeted or full; picks app and scope from `factory.yml`; requires valid authorization; confirmation shows exact targets and rules). **Stop now** = cancel run (runner is destroyed by the workflow's cleanup job).
4. **Authorization** — form to create or renew `security/pentest-authorization.md`; opens a PR that the security team approves from the same screen.

Visibility: findings marked high/critical show full evidence only to the security role. Others see the title, status and fix PR.

### 5.11 Releases (Gate 3)

**Shows:** items ready to release grouped by app, draft release notes (generated), pending production approvals, release history with what went out and who approved.

**Actions:**

| Action | Who | How |
|---|---|---|
| Create release | Release manager | Pick items → dispatch `factory-release` (`items`, `app`) |
| Edit release notes | Release manager | Edits stored as a comment the release workflow reads before publishing |
| **Approve deployment** | Environment reviewer | `GET .../actions/runs/{id}/pending_deployments` then `POST .../actions/runs/{id}/pending_deployments` with `state: approved` and a comment |
| Reject deployment | Environment reviewer | Same endpoint with `state: rejected` |
| Roll back | Release manager | Dispatch `factory-release` with `mode: rollback`, `to: <previous release>`; triggers the app's own rollback/deploy of the previous tag |

### 5.12 Settings

Every setting edits `factory.yml` or GitHub configuration **through a pull request**, so configuration changes are reviewed and audited like code.

| Section | What you can do | How |
|---|---|---|
| Apps & repos | Add/remove apps; add a repo to an app; edit build/test/lint commands; staging URL; release method | Form → validated against `factory.schema.json` in the browser → commit to branch `config/<change>` → open PR → merge from the same screen if you can |
| Add repo to App installation | Opens GitHub's installation page for the App | Link (GitHub requires the org owner there) |
| Bundles | Browse catalogue with versions and changelogs; pin/upgrade versions; enable premium bundles; view a client override | Config PR |
| Policies & budgets | Risk tier rules, limits, never-edit paths, mode (shadow/live/paused), monthly budget | Config PR; **Pause factory** is a one-click config PR that can be merged immediately |
| Model provider | Provider, region, model IDs per role, test connection | Config PR; **Test** dispatches `factory-selftest` |
| Runners | See self-hosted runners and their status; get registration token | `GET /repos/{o}/{r}/actions/runners` (admin); registration token endpoint |
| Intake | Jira mapping; issue templates editor | Config PR / template files PR |
| Secrets | See which secrets exist (never values), add/rotate | `GET .../actions/secrets`; `PUT` with libsodium-encrypted value |
| Engine updates | Current version, available versions, changelog; **Update** | Approve/merge the mirror's update PR (`PUT /repos/{o}/factory-engine/pulls/{n}/merge`) |
| People & roles | Spec approvers per app, release reviewers, security team | CODEOWNERS PR; environment reviewers API |
| Notifications | Slack/Teams events | Config PR |

### 5.13 All runs

Global list of factory workflow runs with filters (stage, status, app), queue length, active runners, spend today. Bulk cancel. Useful when something goes wrong.

### 5.14 Metrics & reports

Charts from `factory-data/metrics/*.json`: merge rate, rework rate, spec acceptance, time to spec / merge / fix, revert rate, slop-guard hits per 1,000 lines, cost per merged item — per app and over time. **Generate report now** = dispatch `factory-report`. **Export** as PDF (browser print) or CSV for management.

---

## 6. Action → API reference

"User" = the person's user token from *Sign in with the factory App*. "User → App" = the person starts a workflow, and the agents inside it work with the App's own narrowed token.

| Area | Action | API call | Token |
|---|---|---|---|
| Intake | New request | `POST /repos/{o}/{f}/issues` | User |
| Intake | Import Jira key | Dispatch `factory-intake` | User (triggers App work) |
| Spec | Generate / regenerate | Dispatch `factory-spec` | User → App |
| Spec | Line comment | `POST /repos/{o}/{f}/pulls/{n}/comments` | User |
| Spec | Edit spec | `PUT /repos/{o}/{f}/contents/{path}` on spec branch | User |
| Spec | Approve | `POST /repos/{o}/{f}/pulls/{n}/reviews` (`APPROVE`) | User |
| Spec | Merge (Gate 1) | `PUT /repos/{o}/{f}/pulls/{n}/merge` | User |
| Build | Start / revise | Dispatch `factory-build` | User → App |
| Review | Approve app PR | `POST /repos/{o}/{a}/pulls/{n}/reviews` | User |
| Review | Merge app PR (Gate 2) | `PUT /repos/{o}/{a}/pulls/{n}/merge` | User |
| Review | Re-run checks | `POST /repos/{o}/{a}/actions/runs/{id}/rerun-failed-jobs` | User |
| Verify | Scan / pen test | Dispatch `factory-verify` | User → App |
| Findings | Triage | Labels + comments on finding issue | User |
| Fix | Send to fix | Dispatch `factory-fix` | User → App |
| Release | Create | Dispatch `factory-release` | User → App |
| Release | Approve (Gate 3) | `POST /repos/{o}/{f}/actions/runs/{id}/pending_deployments` | User |
| Runs | Cancel / re-run | `POST .../actions/runs/{id}/cancel` / `rerun` | User |
| State | Refresh | Dispatch `factory-reconcile` | User → App |
| Settings | Change config | Branch + commit + PR + merge on `factory.yml` | User |
| Settings | Secrets | `PUT /repos/{o}/{f}/actions/secrets/{name}` | User (admin) |
| Settings | Release reviewers | `PUT /repos/{o}/{f}/environments/production` | User (admin) |
| Engine | Update | Merge mirror update PR | User (admin) |
| Setup | Create App | GitHub manifest flow + `POST /app-manifests/{code}/conversions` | Temporary setup token |
| Setup | Deploy sign-in helper | Dispatch `factory-auth-helper` | Temporary setup token → App |
| Sign-in | Exchange / refresh | Helper `POST /token`, `POST /refresh` | — |
| Sign-out | Revoke | `DELETE /applications/{client_id}/token` via helper | — |

---

## 7. How the UI knows what is happening

```mermaid
sequenceDiagram
    actor P as Person
    participant UI as Dashboard
    participant API as GitHub API
    participant WF as Factory workflow

    P->>UI: Click "Generate spec"
    UI->>API: POST workflow dispatch (issue 42)
    API-->>UI: 204 accepted
    UI->>UI: Card shows "starting…" (optimistic)
    API->>WF: Start run
    WF->>API: Update status comment + labels as it works
    loop every 10–15 s while a run is active (30–60 s when idle)
        UI->>API: GraphQL query with ETag
        API-->>UI: 304 not modified or new state
    end
    UI-->>P: "Spec ready for review" + notification
```

- **Polling, not push.** GitHub cannot push to a static page. The UI polls with conditional requests (`If-None-Match`); `304 Not Modified` responses do not count against the rate limit.
- **Fast mode** (10–15 s) only while the person is looking at something running; otherwise 30–60 s; paused when the tab is hidden.
- **Finding the run** after a dispatch: the dispatch carries a `request_id` input; the UI looks for the run whose name contains it.
- **Browser notifications** (optional) when something in *My inbox* appears.
- **Rate limits:** 5,000 requests/hour per user is plenty with GraphQL batching and ETags; the UI shows a warning if a person gets close.

---

## 8. Data the UI reads

| Data | Source |
|---|---|
| Work items, stages, metadata | Factory issues + status comment metadata (GraphQL) |
| Specs | `specs/**` files and spec PRs |
| App PRs, checks, reviews | App repos (GraphQL, user token — person needs read access) |
| Runs, artifacts | Actions API on the factory repo |
| Findings index, metrics, cost | JSON on the `factory-data` branch (`GET /repos/{o}/{f}/contents/...?ref=factory-data`) |
| Config | `factory.yml` (parsed and validated in the browser) |
| Staging versions | Reconciler-written metadata (never called directly from the browser) |

If a person lacks read access to an app repo, its PR panel shows "No access to acme/shop-payments" instead of failing the whole page.

---

## 9. Security of the dashboard

| Risk | Control |
|---|---|
| XSS through issue/spec/PR content | Markdown rendered to HTML then sanitised (DOMPurify); Mermaid in strict security mode; no `dangerouslySetInnerHTML` on raw content |
| Token theft | Strict Content Security Policy (`connect-src` only `api.github.com` and the sign-in helper; no inline scripts; no third-party scripts or fonts); 8-hour user tokens in `sessionStorage`; refresh token stored only if the person opts in; **Sign out** revokes the token |
| Over-privileged tokens | User tokens are capped by both the App and the person's access; workflow tokens are narrowed per job; setup token expires in a day and is revoked after setup |
| Sign-in forgery (CSRF) | Random `state` checked on return; helper accepts requests only from the dashboard's origin |
| Helper compromise | Helper holds only the client secret (not the private key); can be rotated from the App settings; it stores nothing |
| Clickjacking / accidental approvals | Confirmation sheet for every gate action showing exactly what is approved (spec version SHA, PR head SHA, release items) — the API call includes that SHA so a changed PR cannot be merged by mistake (`sha` parameter on merge) |
| Supply chain of the UI | Dependencies pinned and audited in engine CI; built artifact checksummed; Pages deploy only from the factory's own workflow |
| Sensitive findings | Evidence for high/critical findings shown only to the security role, and stored only in private repos |

---

## 10. Building it (technical outline)

| Concern | Choice | Why |
|---|---|---|
| Framework | Vite + React + TypeScript | Common, simple, static output |
| GitHub client | Octokit (REST + GraphQL) | Official, typed |
| Data cache | TanStack Query | Polling, caching, ETags, retries with little code |
| Markdown | `marked` + DOMPurify; Mermaid (strict mode) | Specs contain diagrams |
| Diffs | A lightweight diff viewer component | Code review tab |
| Charts | One small chart library | Metrics |
| Encryption for secrets | `libsodium-wrappers` (sealed box) | What GitHub's secrets API requires |
| Config validation | `ajv` with `factory.schema.json` | Same schema as the workflows |
| Styling | Plain CSS variables or Tailwind; light/dark | Keep it simple |
| Tests | Vitest (logic) + Playwright against a mocked GitHub API | Gate actions must be tested |

```
ui/
├── src/
│   ├── api/            # octokit wrappers: issues, prs, runs, contents, secrets, environments
│   ├── auth/           # App sign-in (redirect, state, helper calls), setup token, capability map
│   ├── model/          # work item parsing (labels + metadata), stage machine
│   ├── screens/        # setup, home, new, item/*, security, releases, runs, metrics, settings/*
│   ├── components/     # board, spec viewer, diff viewer, confirm sheet, findings table
│   └── config.ts       # reads config.json written at deploy time
├── public/
└── tests/
```

---

## 11. What still needs GitHub itself

A few things GitHub only allows on github.com. The dashboard links straight to the right page and then picks up the result:

- Creating the GitHub App (manifest flow ends on a GitHub confirmation page).
- Installing the App and choosing repos (org owner, on GitHub).
- Authorising the App the first time you sign in (one click on GitHub).
- Creating the temporary setup token (first-time setup only).
- Uploading images into issue bodies.

Everything else in this document is done inside the dashboard.

---

## 12. Build order

| Version | Scope | Plan phase |
|---|---|---|
| v0 — read-only | Sign-in (token paste for development), board, work item overview, spec viewer, PR status | Phase 2 |
| v1 — gates | New request, generate/regenerate spec, spec comments/edit/approve/merge, revise, app PR approve/merge, runs tab, refresh | Phase 3 |
| v2 — security | Findings, scans, pen-test start/stop, authorization form, triage actions | Phases 4–5 |
| v3 — full lifecycle | Releases + approvals + rollback, metrics, timeline/audit export | Phase 6 |
| v4 — self-service | Sign in with the factory App + helper, setup wizard, settings editor, secrets, engine updates, people & roles | Phase 7 |
