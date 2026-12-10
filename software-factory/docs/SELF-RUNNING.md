# Self-running factory (update, December 2026)

The factory now creates its own work. It watches signals the client already has, turns them into **work orders**, does the work in the client's GitHub Actions, and hands people a finished change with **proof**. People approve; they don't drive.

This adds to the existing design. Nothing in [ARCHITECTURE.md](ARCHITECTURE.md) is replaced: same factory repo (the workflow's built-in token, or the client's own optional identity, ADR-040), same Pages dashboard, same bundles.

## Two ways an order starts

| Source | Signal | Example order |
|---|---|---|
| Sensor | Dependabot or code-scanning alert (polled by the sensors workflow; Dependabot alerts need a client identity) | Patch a CVE in a dependency |
| Sensor | Failed workflow run on the default branch | Fix the failing build |
| Sensor | New issue, including ones Jira or Sentry push into GitHub | Fix a reported production error |
| Sensor | Nightly scheduled workflow | Upgrade stale dependencies |
| Person | "New order" on the dashboard (opens a pre-filled issue form on GitHub), or a new issue | Build a feature: spec, approve, build, PR |

Sensors are one scheduled workflow that polls GitHub (alerts, failed runs, new issues) plus a nightly check. No webhook, no extra service.

## Simplest shape

- **Nothing installed from outside the client.** The workflows use the built-in `GITHUB_TOKEN` by default; the client's own App or service account is optional, for other repos and unattended merges (ADR-040). No separate server or infrastructure.
- **Brain and hands run as GitHub Actions** in the client's factory repo, with the client's own model keys.
- **Memory is plain files and issues** in the factory repo, building org-wide knowledge over time.
- **The Pages dashboard is the factory floor:** every order, its current station, and its proof. It reads a published snapshot and holds no tokens; actions open GitHub (ADR-041).
- **Permissions follow lanes:** a client that turns on only vulnerability fixing grants only what that lane needs.

## The proof gate

Every order ends with a proof bundle a person can check without reading code: tests that fail before and pass after, a rescan showing the finding gone, and side-by-side runs where relevant. A person approves or rejects; the factory never merges on its own by default.

## Closest existing products

| Product | What overlaps | What it lacks vs this plan |
|---|---|---|
| [Cursor Automations](https://cursor.com/workflows/autonomous-agents) | Calls itself "the AI software factory"; event-triggered agents for [CI autofix](https://cursor.com/workflows/autonomous-agents/ci-autofix) and [vulnerability remediation](https://cursor.com/docs/vulnerability-remediation) with tests-first fix PRs | Runs in Cursor's cloud, not the client's own Actions; a developer tool, not an order-and-proof floor |
| [OpenHands](https://openhands.dev/blog/remediating-cves-at-scale-with-agents) | Fix-vulnerabilities workflow from Trivy, Snyk, Veracode or Checkmarx reports; [risk-scored auto-merge of low-risk fixes](https://www.openhands.dev/blog/introducing-openhands-teams) | Security lane only; you assemble the factory yourself |
| [Claude Code Security](https://www.anthropic.com/news/claude-code-security) | Scans code and proposes patches for human review | Finding and fixing only; no orders, dashboard or other lanes |
| [Factory.ai](https://factory.ai/news/software-factory) | Broad agent platform rebranded as software factories | Seat-priced developer platform, not self-running from client signals |
| [GitHub Agentic Workflows](https://github.blog/changelog/2026-10-28-github-agentic-workflows-generally-available) | Agents in Actions, triggered by repo events, free on all plans | A building block, not a product with orders, proof or a floor view |

**The edge is the combination:** self-running from the client's own signals, everything inside the client's GitHub, one floor view, and proof on every change.

## Plan impact

Add a **sensors** step after Phase 4 (vuln-scan + sec-fix): wire Dependabot and code-scanning alerts, failed runs and a nightly check to create orders automatically. Start with the CVE-in, verified-fix-out loop, because its proof (rescan plus tests) is the clearest.
