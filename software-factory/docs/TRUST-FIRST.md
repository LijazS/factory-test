# Trust-first factory (direction, December 2026)

**Lumen Factory is an AI delivery team that runs inside the client's network, acts only under the client's own identities, and hands them audit-ready proof for every change.**

This is the current direction. It keeps the engine, bundles, receipts, sensors and dashboard already built, and changes three things: **no GitHub App from anyone outside the client**, **proof aimed at auditors and executives, not only engineers**, and **delivery as a solution UST deploys for clients**, not a product clients must approve. Decisions: ADR-040 to ADR-042 in [DECISIONS.md](DECISIONS.md). Build plan: [`build/PLAN-ROUND4.md`](../../build/PLAN-ROUND4.md).

---

## Why the change

Enterprises rarely distrust AI writing code. They distrust two things:

1. **Outside code holding inside access.** Security teams won't approve a GitHub App, OAuth app or hosted service they don't own. A factory that needs one never gets past procurement.
2. **Changes nobody can explain later.** Auditors and change boards need to know what changed, why, who approved it and what checked it.

Most factories sell "agents that write code faster". That is becoming a commodity. A factory that sells **trust** is different.

## The five principles

| # | Principle | What it means in practice |
|---|---|---|
| 1 | **Inside the client's walls** | Runs on their GitHub Actions runners with their model account (Bedrock, Vertex, Foundry or their key). No server, no telemetry, nothing phones home. |
| 2 | **No outside identity, ever** | Nothing to install that we control. Work runs under identities the client already owns (see below). |
| 3 | **Every change ships with proof** | A receipt per change, signed with GitHub's built-in attestations and mapped to the controls auditors ask about. |
| 4 | **Autonomy is earned with data** | The autonomy ladder (ADR-020) is promoted only by numbers from receipts, through a PR the client's security owners approve. |
| 5 | **The client owns the learning** | Rules learned from human corrections live as plain files in the client's repo. If they stop using us, they keep them. |

## Identities: all owned by the client

| Mode | Who acts | What it can do | Needs approval from security? |
|---|---|---|---|
| **Person** | A named developer, in Claude Code on their machine | Make changes and push with plain `git push origin`, including workflow files | No: it's their normal access |
| **Built-in token** (default in CI) | The workflow's own `GITHUB_TOKEN`, per job, least privilege | Specs, code PRs, reviews as comments, verify, receipts, attestations, labels, comments, sensors, reports, in **the same repo** | No: nothing is installed |
| **Client identity** (optional) | The client's own service account or their own GitHub App | Cross-repo work, workflow-file changes, unattended auto-pass merges | Only if the client chooses it |

What the built-in token can't do, and how the factory handles it:

| Limit | Handling |
|---|---|
| Can't create or change files under `.github/workflows/` | Those changes (CI migrations, engine upgrades) are made in **Person** mode, or by a client identity |
| Works in one repo only | Default topology is **factory in the app repo**. Multi-repo apps use a client identity |
| PRs it opens don't start other workflows | The factory runs its own verify job on the PR and dispatches what it needs (`workflow_dispatch` is allowed) |
| Can't be a ruleset bypass actor for auto-pass | "Pass on its own" needs a client identity; without one, everything stays human-merged |

## The dashboard: report plus actions via GitHub

The Pages dashboard stays the factory floor, but it holds **no tokens and no sign-in helper**.

- **Data** comes from a snapshot the factory's own workflows publish with each Pages deploy.
- **Actions** hand off to GitHub, where the person is already signed in:
  - start or repeat work → a `/factory` command the dashboard copies for the person to paste as a comment, such as `/factory spec 12`. The verbs are `spec`, `build`, `revise`, `retry`, `investigate`, `qa`, `stop` and `resume-line`
  - approving a spec is **merging the spec pull request** (ADR-004), and promotion up the autonomy ladder is **merging the ladder's pull request**; both happen on GitHub's pull request page, not through a command
  - new order → a pre-filled issue form
  - run a workflow → GitHub's own "Run workflow" screen
- The person confirms on GitHub, so GitHub records the action under their name.

Command comments are an attack surface ("Comment and Control"). The command workflow accepts only a fixed grammar, only from people with write access, and never passes comment text to a model as instructions.

## Proof for auditors and executives

**Receipts become evidence packs.** Each one adds:
- model, prompt and bundle versions
- the controls it satisfies: SOC 2 CC8.1 (change management), ISO 27001 A.8.32 (change management), an ITIL change record

Each is attested in CI.

**The weekly report speaks business:**
- backlog burned
- engineer-hours saved (from a per-kind baseline the client sets)
- cost per change (tokens times price)
- CVE exposure window, before and after
- pipelines migrated
- DORA trend

## Where it starts: modernization work

Start with work whose value is easy to measure and easy to prove:

1. **CI migrations:** GitLab or Jenkins to GitHub Actions. The `migrate-ci` bundle, ported from the owner's migration harness.
2. **CVE backlog clean-up:** already built as vuln-scan and sec-fix.
3. **Runtime and framework upgrades:** later.

Features and bug fixes stay available; they just aren't the opening pitch.

## How it's delivered

As a **UST delivery accelerator**. For each engagement, UST engineers:
1. deploy the factory inside the client's GitHub
2. run it on the client's backlog
3. report outcomes: pipelines migrated, CVEs closed, hours saved

The client pays for outcomes. Nothing has to be sold as third-party software, because nothing third-party holds access.

## What stays the same

Most of the system carries over unchanged:
- engine, bundles and the agent/publish split (agents never hold write tokens)
- receipts and the hash-chained activity log
- hidden tests, Stop the line, sensors that poll, the autonomy ladder
- bring-your-own model and the egress lock
