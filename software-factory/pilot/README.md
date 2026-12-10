# Pilot kit

Everything a UST team needs to take Lumen Factory to a client's security team, finance sponsor and first pilot. Built in phase T7 of [PLAN-ROUND4.md](../../build/PLAN-ROUND4.md). The rewritten client setup guide is the remaining T7 item and waits for the dashboard phase (T2).

| File | For | What it is |
|---|---|---|
| [SECURITY-REVIEW.md](SECURITY-REVIEW.md) | Client security team | What runs where, what is installed, identity modes, a generated per-job permissions table, secrets, data flows, the agent/publish split, prompt-injection controls, audit trail, Stop the line, known limits |
| [THREAT-MODEL.md](THREAT-MODEL.md) | Client security team, UST reviewers | STRIDE per trust boundary; each threat with its control and the file or test that enforces it; gaps marked |
| [roi-calculator.html](roi-calculator.html) | Sponsor, UST lead | One offline page: plan an engagement, same formulas as [ROI.md](../docs/ROI.md). Inputs are estimates; it measures nothing |
| [PITCH.md](PITCH.md) | UST leads | Slide-by-slide outline for an internal deck, with speaker notes and a Mermaid diagram |
| [PILOT-PLAN.md](PILOT-PLAN.md) | Delivery team | Prerequisites, week by week, what is measured and where it comes from, exit criteria |
| [tools/permissions_table.py](tools/permissions_table.py) | Anyone | Generates the permissions table from `.github/workflows/engine-*.yml` (Python 3, PyYAML) |
| [tools/roi.test.js](tools/roi.test.js) | Maintainers | Node test of the calculator against a hand-calculated case |

Commands (from the repo root):

```
python3 software-factory/pilot/tools/permissions_table.py                                  # print the table
python3 software-factory/pilot/tools/permissions_table.py --write software-factory/pilot/SECURITY-REVIEW.md   # refresh it in place
node software-factory/pilot/tools/roi.test.js
```

Rules for this kit: every statement is about code in this repo; example numbers are labelled as examples; items not yet run on GitHub are marked (build/ISSUES.md #51 to #73). Re-run the permissions script whenever an `engine-*.yml` changes.
