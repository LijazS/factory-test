# onboard

Readiness report for one repo before the factory works on it (CONTRACTS.md section 37). A script bundle: no model, no network. `engine-onboard.yml` runs `gitleaks` and `onboard.js gather` around it, then `onboard.js write`.

| File | Job |
|---|---|
| `main.py` | Pure checks. Turns `facts.json` plus the gitleaks output into the report. Reuses `../vuln-scan/main.py` to normalise gitleaks (which redacts secret values). |
| `onboard.js` | Reads GitHub for the facts (`gather`), merges the report into `factory-data` (`write`). |

## Checks

| Check | ok | warn | unknown | blocked |
|---|---|---|---|---|
| Secrets scan | gitleaks ran, no findings | | gitleaks did not finish | any finding |
| Stack | a stack was detected | none detected | | |
| Test command | one was found | none found | | |
| CI history | latest run passed and at most 30% of the last 20 default-branch runs failed | no runs, latest run failed, or too many failures | runs not readable | |
| Branch protection | classic protection or a ruleset applies to the default branch | none | not readable | |
| CODEOWNERS | `.github/CODEOWNERS`, `CODEOWNERS` or `docs/CODEOWNERS` exists | missing | | |

Report status: `blocked` when any check is blocked, else `attention` when any check is warn or unknown, else `ready`. CI history counts finished runs (success against failure and timed out); it shows whether the default branch builds, not which step ran the tests.

## Output

- `factory-data/onboarding/<app>.json`: `{version, app, updated_at, repos: {"owner/name": report}}`. A rerun replaces that repo's report and keeps the app's other repos. Not written in `policies.mode: paused`.
- The report: `{version, repo, app, generated_at, run_url, status, default_branch, stack, checks: [{id, title, status, detail, fix}], secret_findings: [{fingerprint, rule_id, path, line, severity}]}`. Secret values are never stored: findings carry the place, not the text.
- `result.json`: `success` for ready and attention, `needs_human` (with `findings`) for blocked. The workflow fails the run for blocked repos.
- The job summary holds the same table.
