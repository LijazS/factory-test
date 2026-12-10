# Context: factory design (`software-factory/`)

The GitHub-native design of the factory. Start at `software-factory/README.md` for the pitch and a reading guide.

## Which doc answers what

| Doc | Open it for |
|---|---|
| `README.md` | Pitch, the gates, how it works in five steps, what the client installs |
| `docs/ARCHITECTURE.md` | Components in depth: repo topology, `factory.yml`, work-item states, workflows, identity modes (built-in token, optional client App), bundle runtime, Pages UI, runners, models, security, cost, governance (§19) |
| `docs/TRUST-FIRST.md` | **Current direction:** no outside identity, dashboard without tokens, evidence packs, business report, migrate-ci first (ADR-040–042) |
| `docs/ROI.md` | Business numbers in the weekly report: formulas, inputs the client sets (`report.baseline_minutes`, `report.price`), worked example |
| `docs/SELF-RUNNING.md` | Latest direction: sensors create orders, proof gate, simplest shape, closest competitors |
| `docs/FLOWS.md` | Flowcharts for every flow (Mermaid) |
| `docs/BUNDLES.md` | Bundle format and each bundle's inputs, outputs, tools, guardrails |
| `docs/DASHBOARD.md` | Pages dashboard: snapshot, every screen, GitHub handoff for every action, security |
| `docs/UI-FEATURE-MAP.md` | Every prototype feature mapped to how the dashboard delivers it |
| `docs/DECISIONS.md` | Architecture decision records (ADRs) and open questions |
| `docs/RELEASE.md` | CI/CD, versioning, release and upgrade SOPs |
| `docs/PLAN.md` | Phased build plan (Phase 0 to 7, plus 4b Sensors), metrics, risks |
| `docs/CLIENT-SETUP.md` | Client onboarding steps |
| `pilot/` | Pilot kit: SECURITY-REVIEW, THREAT-MODEL, roi-calculator.html, PITCH, PILOT-PLAN, `tools/permissions_table.py` |
| `examples/` | `factory.yml`, workflows, `bundle.yml`, issue template, GitHub App manifest (optional `client-app` mode), pen-test authorization |
| `diagrams/` | Standalone SVGs of the doc diagrams (`arch-*`, `dash-*`, `flow-*`, `plan-*`, `pitch-*`) |

## Keeping things wired together

- A design change usually means: the relevant `ARCHITECTURE.md` section, its flow in `FLOWS.md`, an ADR in `DECISIONS.md` if it's a decision, and the phase in `PLAN.md` if it changes scope.
- A new doc gets a row in `software-factory/README.md` ("Where to read next") and in the table above.
- If a doc diagram changes, update the matching SVG in `diagrams/` (same name prefix and number; numbers follow the order of the diagrams in the doc, and `mmdc` renders them).
- Config fields mentioned in docs must exist in `examples/factory.yml`, and the other way round.

## Design guardrails already decided

- Lights-on: people sign spec approval, code review and merge, release, and production actions; autonomy per change class is earned and can be revoked.
- Everything runs in the client's GitHub and runners with their own model keys; no server or database of our own in v1.
- No outside identity (ADR-040): the built-in token by default, a named person for workflow-file changes, the client's own identity only if they choose it. The dashboard holds no tokens (ADR-041).
- Hidden tests the agents never see, secret scrubbing, a receipt per change, one **Stop the line** switch.
