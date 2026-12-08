# vuln-scan

Turns scanner output into one deduplicated list of findings, then files and closes `type:vuln` issues. A script bundle: no model, no network, no write access of its own. Design: BUNDLES.md section 2.6, contract: CONTRACTS.md section 16 and 17.

Runtime: `script` (runs `main.py`). The `engine-scan.yml` workflow runs the scanners before it and `sync.js` after it.

## Pieces

| File | Job |
|---|---|
| `tools.json` | Pinned scanner versions and download URLs (osv-scanner, gitleaks, trivy; semgrep from pip). Bump versions here only. |
| `install_tools.py` | Downloads the pinned tools, checks each against the release's checksums file, adds them to `PATH`. |
| `scan.sh` | Runs the enabled scanners on a checkout. A scanner that fails leaves `<tool>.failed`; the rest still run. |
| `import_alerts.py` | Reads open Dependabot and code-scanning alerts into `alerts.json`. A 403 or 404 skips that source. |
| `main.py` | The bundle: normalises and merges everything in `sarif_dir`. |
| `sync.js` | Merges the result into `factory-data/findings/index.json` and opens, updates and closes issues. |

## Input and output

Input (`$INPUT_JSON`): `repo` (`owner/name`) and `sarif_dir` are required; `config`, `root` (a path prefix to strip) and `now` (ISO time, for tests) are optional.

`sarif_dir` holds `semgrep.sarif`, `gitleaks.sarif`, `trivy.sarif`, `osv-scanner.json` (osv-scanner SARIF also works), `alerts.json` and `<tool>.failed` files. A tool counts as run only when its file is valid and has no `.failed` next to it.

Output (`$OUTPUT_DIR`): `result.json` (`outputs.findings`, `outputs.sarif_path`, `outputs.tools_ok`, `outputs.tool_failures`), `scan.json` (what `sync.js` reads) and `merged.sarif` (rebuilt from the normalised findings, so it holds no secret). The status is `needs_human` only when no tool produced usable output.

A normalised finding: `fingerprint, tool, rule_id, severity, title, repo, path, line, package, installed_version, fixed_version, cve, message, first_seen, last_seen`, plus `group` (see below).

## Severity

Scanner severity is kept; the bundle never lowers it. Each finding takes the **highest** of these, and `medium` when none is present:

| Source | Mapping |
|---|---|
| SARIF `level` (result, else the rule's default) | `error` high, `warning` medium, `note` low |
| `security-severity` (result or rule property, CVSS score) | 9.0+ critical, 7.0+ high, 4.0+ medium, above 0 low |
| Severity words in rule tags and trivy messages, osv `database_specific.severity`, Dependabot and code-scanning severities | `critical`, `high`, `moderate` or `medium`, `low` |
| osv-scanner `groups[].max_severity` (score) | same score bands |

So a `note` result with `security-severity` 9.8 is `critical`, and an `error` with score 2.0 stays `high`. Gitleaks findings are always at least `high`: a live secret is urgent, and gitleaks' SARIF level alone would give `medium`, which never opens an issue. Triage by a model (and any severity proposal) comes later.

## Fingerprint

`sha256("tool|rule_id|repo|path|location")`, first 16 hex characters.

- `location` is the whitespace-collapsed code snippet the scanner reports (so a finding survives edits above it), else `L<line>`. Gitleaks always uses the line.
- For dependency findings the last two parts are replaced by `package@installed_version`, so the manifest path does not matter. Dependabot alerts do not say which version is installed, so theirs carry an empty version.
- Paths lose a leading `./`, `file://`, the optional `root` and backslashes. Two results with one fingerprint merge into one, with the higher severity.

## Secrets

For gitleaks the scanner message and snippet are dropped on read. A finding holds only the rule id, path and line, and a fixed message that says to rotate the credential. `scan.sh` also runs gitleaks with `--redact`. The merged SARIF and the issue body are built from the redacted finding.

## Grouping

Dependency findings for the same package in one repo share a `group` (`repo|package`), whatever tool reported them, and so share one issue. Every other finding is its own group.

## findings-sync (`sync.js`)

Reads `factory-data/findings/index.json` (`{version: 1, updated_at, findings: {<fingerprint>: {...finding, status: open|fixed, issue, fixed_at}}}`) and compares this repo's scan with it:

| Case | Action |
|---|---|
| New fingerprint (or one that came back) | Added as `open`. A group whose worst finding is at or above `bundles.vuln-scan.file_min_severity` (default `high`) and has no issue gets a new issue `[vuln] <title> in <repo>` with labels `type:vuln` and `app:<name>`. The issue body ends with a hidden `<!-- factory:meta {fingerprint, fingerprints, repo} -->`; before creating, open `type:vuln` issues are searched for that meta so a failed index write never files a duplicate. |
| Known fingerprint | `last_seen` updated. When a group gained or lost a member, the issue body is rewritten (only while the issue is open). |
| In the index for this repo, not in this scan, and its tool ran fine | `status: fixed`, `fixed_at` set. When every finding of a group is fixed: comment "No longer reported by <tools>.", stage `released` through the set-status code, issue closed as completed. |

A finding whose tool failed or was skipped in this run is left alone: a broken scanner never closes issues. Policy mode `paused`: the plan is logged and nothing is written. The index is written through the Git data API helper of `record-activity` (3 retries on a ref conflict, other repos' records re-read each time).

## Config

```yaml
bundles:
  vuln-scan:
    use: core/vuln-scan@1                         # required by the schema on any bundles entry
    scanners: [semgrep, osv-scanner, gitleaks, trivy-config]   # the default
    file_min_severity: high                       # critical | high | medium | low
    semgrep_config: p/default
    exclude_paths: ["**/tests/fixtures/**", "**/test/fixtures/**"]   # the default; findings under these globs are dropped
runners:
  verify: factory-verify                          # optional; default ubuntu-latest
```

## Limits

- Phase 4 part A: no model triage, no container image scans (`trivy-config` scans IaC only), no CodeQL runs (existing code-scanning alerts are imported).
- Gitleaks scans the working tree, not git history.
- Fixed-detection works per tool: a tool is trusted only when it ran in that scan.

## Ignoring paths

Findings whose path matches a glob are dropped before merging (`**` crosses folders, `*` and `?` stay in one). The globs are `bundles.vuln-scan.exclude_paths` (replaces the default `**/tests/fixtures/**`, `**/test/fixtures/**`) plus the optional repo file `.factory/scan-ignore` in the scanned repo (one glob per line, `#` comments). Onboard's secrets check uses the same rules. A finding that drops out of the scan is closed like a fixed one.
