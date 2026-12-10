# Flows

Flowcharts and sequence diagrams for every path through the factory. Each one matches the components in [ARCHITECTURE.md](ARCHITECTURE.md) and the bundles in [BUNDLES.md](BUNDLES.md).

Contents:

1. [End-to-end lifecycle](#1-end-to-end-lifecycle)
2. [Intake (GitHub issue and Jira)](#2-intake)
3. [Spec generation and approval](#3-spec-generation-and-approval-gate-1)
4. [Build across multiple repos](#4-build-across-multiple-repos)
5. [Code review and revision](#5-code-review-and-revision-gate-2)
6. [Bug fix (repro-first)](#6-bug-fix-repro-first)
7. [Verify: deploy detection, scans and pen test](#7-verify)
8. [Security finding → fix → re-verify](#8-security-finding-loop)
9. [Release](#9-release-gate-3)
10. [Reconciler loop](#10-reconciler-loop)
11. [Client onboarding](#11-client-onboarding)
12. [Engine upgrade](#12-engine-upgrade)
13. [Code review: person or pass on its own](#13-code-review-person-or-pass-on-its-own)
14. [Earning and losing autonomy](#14-earning-and-losing-autonomy)
15. [Production action and incident](#15-production-action-and-incident)
16. [Hidden tests in verify](#16-hidden-tests-in-verify)

---

## 1. End-to-end lifecycle

```mermaid
flowchart TB
    subgraph Intake
        I1["GitHub issue"] --> IN["intake bundle<br/>classify · dedupe · tier"]
        I2["Jira (automation)"] --> IN
        I3["Dependabot / CodeQL alerts"] --> IN
        I4["Pen-test report upload"] --> IN
    end

    IN -->|"feature / chore"| SP["spec bundle<br/>spec PR in factory repo"]
    IN -->|"bug"| BF["bugfix bundle<br/>repro test → fix"]
    IN -->|"vuln / pentest"| SF["sec-fix bundle<br/>PoC test → patch"]
    IN -->|"duplicate / unclear"| NH["needs human"]

    SP --> G1{{"Gate 1<br/>spec PR merged?"}}
    G1 -->|"changes requested"| SP
    G1 -->|"merged"| DV["dev bundle<br/>slices → PRs per repo"]

    DV --> SG["slop-guard + CI checks"]
    BF --> SG
    SF --> SG
    SG --> G2{{"Gate 2<br/>PRs reviewed & merged?"}}
    G2 -->|"changes requested"| DV

    G2 -->|"merged"| DEP["App CI/CD deploys to staging"]
    DEP --> VF["verify<br/>vuln-scan + pentest"]
    VF -->|"new findings"| IN
    VF -->|"clean"| G3{{"Gate 3<br/>release approved?"}}
    G3 -->|"approved"| RL["release bundle<br/>notes + trigger deploy"]
    RL --> PROD["Production"]
    PROD --> RP["report bundle<br/>weekly metrics"]
```

---

## 2. Intake

### 2.1 From a GitHub issue

```mermaid
sequenceDiagram
    actor U as Requester
    participant GH as Factory repo (Issues)
    participant WF as factory-intake workflow
    participant BR as bundle-runner (intake)
    participant NX as Next workflow

    U->>GH: Open issue from template (feature / bug)
    GH-->>WF: issues: opened
    WF->>BR: run intake bundle with issue + config
    BR->>BR: parse form, infer app/type/tier, dedupe
    alt clear and new
        BR-->>WF: result next = spec or fix
        WF->>GH: add labels, post status comment
        WF->>NX: dispatch factory-spec or factory-fix (job's token)
    else duplicate
        WF->>GH: comment link to original, label stage:rejected
    else unclear
        WF->>GH: comment with specific questions, label stage:needs-human
    end
```

### 2.2 From Jira

```mermaid
sequenceDiagram
    actor PM as Product manager
    participant J as Jira
    participant API as GitHub API
    participant WF as factory-intake workflow
    participant GH as Factory repo (Issues)

    PM->>J: Move ticket to "Ready for Factory"
    J->>API: Automation rule POST /dispatches (event jira-intake, key, summary, description)
    API-->>WF: repository_dispatch: jira-intake
    WF->>GH: Find issue by Jira key
    alt not found
        WF->>GH: Create factory issue (body + Jira link)
    end
    WF->>WF: Run intake bundle (same as 2.1)
    WF->>J: Comment "Accepted by factory" + link
```

---

## 3. Spec generation and approval (Gate 1)

```mermaid
sequenceDiagram
    actor L as Tech lead
    participant UI as Pages dashboard
    participant API as GitHub
    participant WF as factory-spec workflow
    participant BR as bundle-runner (spec)
    participant FR as Factory repo
    participant B as factory-build workflow

    Note over WF: Started by intake dispatch, or by the person: /factory spec 42 (the dashboard copies it) or Run workflow
    L->>API: comment /factory spec 42 (or Run workflow factory-spec)
    API-->>WF: command workflow dispatches factory-spec
    WF->>BR: spec bundle with work item + read-only repo checkout
    BR-->>WF: spec.md + slices.json + result.json
    WF->>FR: push branch spec/42-coupons, open spec PR
    WF->>FR: status comment: spec ready, label stage:spec-review
    UI-->>L: Snapshot links to the spec PR on GitHub
    alt needs changes
        L->>FR: Review comments on spec PR, comment /factory spec 42
        FR-->>WF: command workflow → regenerate with comments
    else approve
        L->>FR: Approve + merge spec PR (CODEOWNERS required)
        FR-->>B: pull_request closed (merged) on specs/**
    end
```

---

## 4. Build across multiple repos

```mermaid
flowchart TB
    S["Spec merged<br/>slices.json"] --> T["Identity action: job token<br/>(client identity for other repos)"]
    T --> C["Checkout each affected repo"]
    C --> L{"Next slice<br/>(dependency order)"}
    L --> W["Write tests from acceptance criteria"]
    W --> IM["Implement"]
    IM --> RUN["Run build · test · lint<br/>(commands from factory.yml)"]
    RUN -->|"red, budget left"| IM
    RUN -->|"red, budget exhausted"| NH["needs human<br/>keep branch, draft PR, explain"]
    RUN -->|"green"| MORE{"More slices?"}
    MORE -->|"yes"| L
    MORE -->|"no"| SG["slop-guard on each repo diff"]
    SG -->|"fail"| IM
    SG -->|"pass"| PR["Open/update one PR per repo<br/>draft until all repos green"]
    PR --> RDY["Mark all PRs ready for review<br/>link to work item + spec"]
    RDY --> ST["Status: stage:code-review"]
```

Multi-repo rule: PRs for the same work item become "ready for review" together, so reviewers see the whole change. Each PR description lists its sibling PRs.

---

## 5. Code review and revision (Gate 2)

```mermaid
sequenceDiagram
    actor E as Engineer (code owner)
    participant AR as App repo PR
    participant FR as Factory issue
    participant WF as factory-build (revise)
    participant RC as reconciler

    E->>AR: Review factory PR
    alt changes requested
        E->>AR: Comment with requested changes
        E->>AR: /factory revise (comment on the PR)
        AR-->>WF: command workflow dispatches factory-fix (revise)
        WF->>AR: dev bundle re-runs on same branch with review comments
        WF->>AR: push commits, reply to each comment
    else approved
        E->>AR: Approve + merge (branch protection applies)
    end
    RC->>AR: (every 10 min) read PR states
    RC->>FR: all linked PRs merged → stage:deploying
```

---

## 6. Bug fix (repro-first)

```mermaid
flowchart TB
    B["type:bug work item"] --> CTX["Gather context<br/>report, logs, stack traces, code"]
    CTX --> RT["Write a test that should fail<br/>if the bug is real"]
    RT --> RUN1["Run test on base branch"]
    RUN1 -->|"passes (no repro)"| TRY{"Budget left?"}
    TRY -->|"yes"| RT
    TRY -->|"no"| NH["needs human:<br/>what was tried, questions"]
    RUN1 -->|"fails (reproduced)"| FIX["Implement fix"]
    FIX --> RUN2["Run repro test + full suite"]
    RUN2 -->|"fail"| FIX
    RUN2 -->|"pass"| SG["slop-guard"]
    SG --> PR["PR with repro test + fix<br/>before/after evidence"]
```

---

## 7. Verify

### 7.1 Detecting the deploy and running checks

```mermaid
sequenceDiagram
    participant RC as reconciler
    participant STG as Staging
    participant WF as factory-verify workflow
    participant VS as vuln-scan bundle (factory-verify runner)
    participant PT as pentest bundle (factory-pentest runner)
    participant FR as Factory repo

    RC->>STG: GET version_url for each app repo
    alt staging has the merge commits
        RC->>WF: dispatch verify(work item)
        WF->>VS: scan changed repos + images
        VS-->>WF: findings (fingerprinted)
        opt tier 1 or 2 and pentest enabled
            WF->>WF: check pentest-authorization.md valid + target in scope
            WF->>PT: targeted pentest on changed endpoints
            PT-->>WF: findings with PoC only
        end
        WF->>FR: file new findings as work items (dedupe)
        alt blocking finding linked to this change
            WF->>FR: stage:fixing on original item
        else clean
            WF->>FR: stage:ready-to-release
        end
    else not deployed yet
        RC->>RC: wait, flag needs-human after timeout
    end
```

### 7.2 Pen-test run inside the sandbox

```mermaid
flowchart TB
    S["Start pentest run"] --> A{"Authorization file valid?<br/>date window, targets, signer"}
    A -->|"no"| X["Refuse; comment why"]
    A -->|"yes"| N["Provision ephemeral runner<br/>egress: scope + model endpoint only"]
    N --> R["Recon<br/>endpoints, auth, tech stack"]
    R --> H["Hypotheses<br/>ranked by likely impact"]
    H --> E["Exploit attempt<br/>(non-destructive rules)"]
    E -->|"no proof"| H
    E -->|"proof"| P["Write PoC + repro steps<br/>save evidence artifact"]
    P --> M{"More time/budget?"}
    M -->|"yes"| H
    M -->|"no"| REP["Report: findings with PoC only"]
    REP --> D["Destroy runner<br/>upload full command/traffic log"]
```

---

## 8. Security finding loop

```mermaid
flowchart LR
    F["Finding<br/>(scanner or pentest)"] --> FP{"Fingerprint<br/>already open?"}
    FP -->|"yes"| UPD["Update existing item<br/>(last seen, evidence)"]
    FP -->|"no"| NEW["New type:vuln / type:pentest item"]
    NEW --> TR["Triage<br/>severity, reachability, owner repo"]
    TR -->|"tier 0-1"| SF["sec-fix bundle<br/>PoC → regression test → patch"]
    TR -->|"tier 2 (e.g. major upgrade)"| SP["spec first"]
    SF --> PR["Fix PR"] --> G2{{"Gate 2 merge"}}
    G2 --> DEP["Staging deploy"] --> RV["Re-run PoC / rescan"]
    RV -->|"still exploitable"| SF
    RV -->|"closed"| CL["Close finding<br/>record time-to-fix"]
```

---

## 9. Release (Gate 3)

```mermaid
sequenceDiagram
    actor RM as Release manager
    participant UI as Run workflow page / issue
    participant WF as factory-release workflow
    participant ENV as Environment "production"
    participant AR as App repos
    participant CD as App CI/CD
    participant J as Jira

    RM->>UI: open Run workflow factory-release (the dashboard links it)
    UI->>WF: dispatch release(items ready_to_release)
    WF->>WF: release bundle drafts notes from specs + PRs
    WF->>ENV: job uses environment production
    ENV-->>RM: Approval request (required reviewers)
    RM->>ENV: Approve
    ENV-->>WF: continue
    WF->>AR: create tag / GitHub release per repo (or dispatch app deploy workflow)
    AR-->>CD: app's own pipeline deploys to production
    WF->>UI: items → stage:released (labels)
    WF->>J: transition tickets to Done
```

---

## 10. Reconciler loop

```mermaid
flowchart TB
    T["Every 10 min · or Refresh button · or repository_dispatch"] --> Q["Query open items in<br/>code-review · deploying · verifying"]
    Q --> EACH{"For each item"}
    EACH --> CR{"stage = code-review"}
    CR -->|"all PRs merged"| D1["→ deploying"]
    CR -->|"any PR closed unmerged"| NH1["→ needs-human"]
    EACH --> DP{"stage = deploying"}
    DP -->|"staging has merge commits"| V1["dispatch verify → verifying"]
    DP -->|"timeout"| NH2["→ needs-human"]
    EACH --> VR{"stage = verifying"}
    VR -->|"verify run finished"| OUT["apply verify result"]
    D1 & V1 & OUT --> W["Write metrics snapshot"]
```

---

## 11. Client onboarding

```mermaid
flowchart TB
    A["1. Create factory repo<br/>from template"] --> B["2. Optional: choose a client identity<br/>(FACTORY_IDENTITY: client-app or client-token)"]
    B --> D["3. Add secrets<br/>model role or key, optional Jira and Slack"]
    D --> E["4. Run 'factory-setup' workflow<br/>labels, factory-data branch, Pages,<br/>review rule on specs/, draft factory.yml PR"]
    E --> F["5. Review and merge factory.yml<br/>(the draft PR scanned the repos)"]
    F --> P["6. Create environment 'production'<br/>with required reviewers"]
    P --> G["7. Optional: self-hosted runners<br/>verify + pentest"]
    G --> H["8. Optional: Jira automation rule"]
    H --> I["9. Shadow mode first week<br/>draft PRs only"]
    I --> J["10. Go live<br/>everyone opens the Pages dashboard<br/>(no sign-in; actions open GitHub)"]
```

Details in [CLIENT-SETUP.md](CLIENT-SETUP.md).

---

## 12. Engine upgrade

```mermaid
sequenceDiagram
    participant V as Vendor engine repo
    participant M as Client engine mirror
    participant FR as Client factory repo
    actor A as Client platform admin

    V->>V: Tag release v1.5.0 (signed, changelog)
    M->>V: sync-engine (scheduled) checks for new tag
    M->>M: Open PR "Update engine to v1.5.0" with changelog
    A->>M: Review + merge
    M->>M: Move tag v1 to v1.5.0 in mirror
    FR->>M: Next runs use v1 (or pin exact version in factory.yml)
```

---

## 13. Code review: person or pass on its own

```mermaid
flowchart TB
    PR["Factory PR ready<br/>checks green, slop-guard pass,<br/>review bundle (other vendor) pass"] --> M["merge bundle (no model)<br/>re-reads factory.yml + track record"]
    M --> Q1{"App mode = Pass on its own?"}
    Q1 -->|"no"| HUM["Request review from signers<br/>(2 people if critical code)"]
    Q1 -->|"yes"| Q2{"This kind of work allowed<br/>for this code class?"}
    Q2 -->|"no"| HUM
    Q2 -->|"yes"| Q3{"Label hold-for-review?"}
    Q3 -->|"yes"| HUM
    Q3 -->|"no"| MG["Merge with the client identity<br/>(bypasses review ruleset only;<br/>required checks still enforced;<br/>needs a client identity, ADR-040)"]
    MG --> RC["Receipt: rule used + who approved that rule"]
    MG --> SP{"Sampled for spot check?"}
    SP -->|"yes"| SC["Spot-check item for a reviewer"]
    HUM --> ESC{"Waiting longer than<br/>escalation time?"}
    ESC -->|"yes"| BK["Re-request from backup signer<br/>(never auto-approve)"]
```

## 14. Earning and losing autonomy

```mermaid
sequenceDiagram
    participant RC as Reconciler
    participant TR as Track record (factory-data)
    participant FR as Factory repo
    actor CA as Control approvers
    participant MB as merge bundle

    RC->>TR: Change merged and not reverted after 30 days → clean count +1
    alt count reaches threshold (e.g. 50)
        RC->>FR: Open control-change PR on factory.yml
        CA->>FR: Approve + merge (named approvers required)
        Note over MB: From now on this kind may pass on its own
    end
    alt revert, deleted or weakened test, or failed spot check
        RC->>TR: Reset count to 0
        RC->>FR: Remove kind from pass_on_its_own (automatic demotion)
        RC->>FR: Activity log entry with the reason
    end
```

## 15. Production action and incident

```mermaid
sequenceDiagram
    participant PD as PagerDuty
    participant OS as ops-sync (factory-ops runner)
    participant IV as investigate bundle (read-only)
    participant UI as Dashboard
    actor SRE as SRE on call
    participant OPS as factory-ops workflow
    participant ENV as Environment production-ops
    participant AR as Argo CD / cluster

    PD-->>OS: New incident (sync every few minutes)
    OS->>IV: Start investigation
    IV->>IV: Read logs, metrics, recent deploys
    IV-->>UI: Analysis + evidence + suggested runbook actions
    SRE->>UI: Open Run workflow factory-ops (dashboard link, action and app typed in)
    UI->>OPS: workflow dispatch (action, app)
    OPS->>ENV: Wait for approval (unless drilled + allowed for agent)
    SRE->>ENV: Approve
    OPS->>AR: Perform runbook action with scoped credentials
    OPS-->>UI: Result in the next snapshot + activity log
```

## 16. Hidden tests in verify

```mermaid
flowchart LR
    A["Agent job<br/>token: app repo branch only"] -->|"pushes change"| B["Build artifact"]
    B --> V["verify job (no model)<br/>token also reads holdout repo"]
    H[("Holdout repo<br/>QA-owned suites")] --> V
    V -->|"all pass"| OK["Continue to code review"]
    V -->|"a hidden test fails"| BACK["Back to build<br/>agent sees a generic message;<br/>people see the full assertion"]
    QA["QA team in dashboard"] -->|"PRs"| H
```
