# UST internal pitch: outline

Slide-by-slide outline for an internal deck for UST delivery and practice leads. Numbers in brackets are placeholders to fill from the pilot; none is a result. Claims about the product match [TRUST-FIRST.md](../docs/TRUST-FIRST.md) and [SECURITY-REVIEW.md](SECURITY-REVIEW.md). Do not add market statistics or client names without a source.

## 1. Title

**Lumen Factory: an AI delivery accelerator that runs inside the client's GitHub**

- Modernization work (CI migration, CVE backlog) delivered with proof for every change
- Nothing for the client to buy, install or approve from outside their organisation
- Proposal: a [2 to 4]-week pilot with one client team

*Note: One sentence only: it is a way for UST to deliver modernization work faster, and to prove each change afterwards.*

## 2. The problem: why enterprises block outside apps and unexplained changes

- Security teams do not approve a GitHub App, OAuth app or hosted service they do not own
- Auditors and change boards need to know what changed, why, who approved it and what checked it
- AI coding tools can fail on either: outside access, or changes nobody can explain
- Modernization backlogs (pipelines on old CI, open CVEs) sit because the effort is dull and the proof is hard

*Note: The point is that the blocker is rarely "does AI write good code". It is access and accountability. Ask the room which of their clients was stopped at security review.*

## 3. The trust-first answer

- Runs on the client's own GitHub Actions runners with the client's model account
- No outside identity: the workflow's built-in token by default; the client's own identity only if they choose it
- Every change ships with a receipt, attested and mapped to change-management controls
- Autonomy is earned from receipt data, not assumed; people approve at gates

*Note: These are the five principles in TRUST-FIRST.md. Be exact: "nothing installed from outside the organisation" is true by default. The client's own App or token is optional and theirs.*

## 4. How it works

```mermaid
flowchart LR
    W["Work item<br/>(issue, or a sensor finding)"] --> S["Spec<br/>(PR, person approves)"]
    S --> A["Agent job<br/>no write token<br/>egress locked (build, fix)"]
    A -->|"patch + result.json"| P["Publish job<br/>validates, opens PR"]
    P --> V["Verify<br/>checks + hidden tests"]
    V --> H{{"Person reviews and merges"}}
    P --> R["Receipt + activity log<br/>attested"]
    R --> E["Evidence pack<br/>offline verifier"]
    R --> B["Weekly business report"]
```

- The agent that reads untrusted text cannot write; a separate job validates and publishes
- A person merges; the factory does not merge its own PRs today
- One variable (`FACTORY_STOP`) halts everything

*Note: Walk the diagram left to right. The key sentence is the split between the agent job and the publish job.*

## 5. Identity modes

- Person: a named developer in Claude Code makes workflow-file changes
- Built-in token (default in CI): per-job, least privilege, same repo, expires with the job
- Client identity (optional): the client's own service account or their own App, for cross-repo work and unattended merges
- Jobs that need more than the built-in token stop early with a clear message

*Note: Show the table from SECURITY-REVIEW.md section 3 and the generated permissions table in section 4. Be honest that several built-in-token limits are assumptions still to be verified on GitHub (items #51 to #57).*

## 6. Evidence for auditors

- Receipt per change: model, prompt and bundle versions, checks, PR, commits, run link
- Controls claimed only when the receipt proves them: SOC 2 CC8.1, ISO 27001 A.8.32 and others (list in CONTRACTS.md section 14)
- Hash-chained activity log; evidence pack zip with a manifest; an auditor verifies it offline with a standard-library script
- Attestations through GitHub where the client's plan offers them [to verify]

*Note: A claim says the change record is complete; who approved it is shown by the pull request. Do not say "certified" or "compliant". Say "evidence mapped to the controls".*

## 7. The business report

- Weekly: hours saved, cost per change, CVE exposure window, backlog burned, pipelines migrated, DORA measures, controls coverage
- Inputs are the client's own baselines and the model price list; a missing input shows n/a, never a guess
- Hours saved is baseline x count: a claim about avoided effort, not time measured; human review time is not subtracted
- The ROI calculator in this kit uses the same formulas for planning

*Note: Open `roi-calculator.html` and enter the client's own baselines live. Say plainly the numbers on screen are the client's estimates.*

## 8. First lanes

- CI migration (GitLab to GitHub Actions): converter plus agent, a mapping report that lists approximated and unmapped constructs as questions, checks on every PR. Workflow-file changes need Person mode or a client identity
- CVE loop: sensors find, the fix bundle opens a PR with a regression test, exposure window reported
- Features and bug fixes available, not the opening pitch
- Status: the CI migration converter is new and untested on real client pipelines [pilot will show]

*Note: Say the migration lane is built and tested on fixtures only. Pilot one real pipeline first.*

## 9. Delivery model: a UST accelerator

- UST engineers deploy the factory inside the client's GitHub, run it on the client's backlog and report outcomes
- The client pays for outcomes (pipelines migrated, CVEs closed, hours saved), not for software they must approve
- Learnings (team rules from review feedback) live as files in the client's repo; the client keeps them
- Commercial terms: [to be decided with UST leadership]

*Note: Pricing and contract structure are not decided; do not improvise numbers. The "client keeps what it learned" point matters for trust.*

## 10. Pilot plan

- [2 to 4] weeks, one non-production repo first, then one real team
- Week 1 setup and read-only watch; weeks 2 to 3 migration and CVE fixes with every PR reviewed; final week the report and a security-team review
- Success criteria are read from the business report: pipelines migrated, CVEs closed, hours saved against the client's baseline, cost per change, acceptance share [targets agreed with the client before start]
- Exit options: continue, widen, stop

*Note: Details in PILOT-PLAN.md. Agree the baselines and targets in writing before the first run.*

## 11. Risks and what is still to verify

- Built-in-token behaviour not yet verified on GitHub: dispatch from the token, PR-triggered workflows, Dependabot alerts, Pages, team membership, rulesets (ISSUES #51 to #57)
- Attestation availability depends on the client's GitHub plan (#67)
- Migration accuracy on real pipelines (#59 to #63, #70)
- Auto-merge ("pass on its own") is not built
- Dashboard is being reworked to run without a sign-in (phase T2)
- Round-2 adversarial testing not yet re-run in built-in-token mode

*Note: Say this slide out loud. A security reviewer will find these anyway.*

## 12. Ask

- A UST sponsor and a delivery lead for the pilot
- One client conversation partner who has a GitLab pipeline backlog or a CVE backlog [to identify]
- Engineer time to run the pilot and to close the "to verify" items on GitHub [to be sized]
- Decision on commercial model: [open]

*Note: Close with one concrete next step and a date.*
