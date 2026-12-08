#!/usr/bin/env python3
"""vuln-scan bundle: normalise and merge scanner output (CONTRACTS.md section 17). Deterministic, no model.

Reads $INPUT_JSON (repo, sarif_dir; optional root, now) and writes $OUTPUT_DIR/result.json,
$OUTPUT_DIR/scan.json (read by sync.js) and $OUTPUT_DIR/merged.sarif.

sarif_dir holds what engine-scan collected: <tool>.sarif or <tool>.json (semgrep, gitleaks, trivy,
osv-scanner), <tool>.failed (a scanner that did not finish) and alerts.json (imported alerts).
Severity mapping, fingerprints and redaction are documented in README.md. Standard library only.
"""
import hashlib
import json
import os
import re
import sys
from datetime import datetime, timezone

SEVERITIES = ["low", "medium", "high", "critical"]
LEVELS = {"error": "high", "warning": "medium", "note": "low", "none": "low"}
WORDS = {"critical": "critical", "high": "high", "moderate": "medium", "medium": "medium",
         "low": "low", "info": "low", "informational": "low"}
SARIF_LEVEL = {"critical": "error", "high": "error", "medium": "warning", "low": "note"}
MESSAGE_LIMIT = 500
# Findings under these paths are dropped (test fixtures hold fake secrets and old dependencies on purpose).
# bundles.vuln-scan.exclude_paths in factory.yml replaces this list; the repo's own .factory/scan-ignore adds to it.
DEFAULT_EXCLUDES = ["**/tests/fixtures/**", "**/test/fixtures/**"]
IGNORE_FILE = os.path.join(".factory", "scan-ignore")


# ---------------------------------------------------------------- severity (never downgrades)

def rank(severity):
    return SEVERITIES.index(severity)


def top(*severities):
    """The highest of the given severities (None entries are ignored); None when there are none."""
    found = [s for s in severities if s]
    return max(found, key=rank) if found else None


def from_level(level):
    return LEVELS.get(str(level or "").strip().lower())


def from_word(word):
    return WORDS.get(str(word or "").strip().lower())


def from_score(score):
    """CVSS-style 0-10 score: 9+ critical, 7+ high, 4+ medium, above 0 low."""
    try:
        value = float(score)
    except (TypeError, ValueError):
        return None
    if value >= 9:
        return "critical"
    if value >= 7:
        return "high"
    if value >= 4:
        return "medium"
    return "low" if value > 0 else None


# ---------------------------------------------------------------- fingerprint and shape

def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def norm_path(uri, root=""):
    path = str(uri or "").replace("\\", "/")
    if path.startswith("file://"):
        path = path[len("file://"):]
    prefix = root.replace("\\", "/").rstrip("/") + "/" if root else ""
    if prefix and path.startswith(prefix):
        path = path[len(prefix):]
    while path.startswith("./"):
        path = path[2:]
    return path.lstrip("/")


def norm_location(tool, snippet, line):
    """The code location part of the fingerprint: the whitespace-collapsed snippet when the scanner gives one
    (so a finding survives edits above it), else the line. Gitleaks snippets hold the secret: line only."""
    if tool != "gitleaks" and snippet:
        collapsed = " ".join(str(snippet).split())[:200]
        if collapsed:
            return collapsed
    return f"L{line or 0}"


def fingerprint(tool, rule_id, repo, path="", location="", package=None, installed_version=None):
    """First 16 hex chars of sha256(tool|rule_id|repo|path|location); for SCA package@installed_version
    replaces path and location."""
    where = f"{package}@{installed_version or ''}" if package else f"{path}|{location}"
    raw = f"{tool}|{rule_id}|{repo}|{where}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def group_key(repo, package, fp):
    """SCA findings for one package in one repo share an issue; everything else is its own group."""
    return f"{repo}|{package}" if package else fp


def make_finding(*, tool, rule_id, severity, title, repo, now, path="", line=None, message="", snippet=None,
                 package=None, installed_version=None, fixed_version=None, cve=None):
    location = norm_location(tool, snippet, line)
    fp = fingerprint(tool, rule_id, repo, path, location, package, installed_version)
    return {
        "fingerprint": fp,
        "tool": tool,
        "rule_id": rule_id,
        "severity": severity,
        "title": str(title)[:200],
        "repo": repo,
        "path": path,
        "line": line,
        "package": package,
        "installed_version": installed_version,
        "fixed_version": fixed_version,
        "cve": cve,
        "message": str(message or "")[:MESSAGE_LIMIT],
        "first_seen": now,
        "last_seen": now,
        "group": group_key(repo, package, fp),
    }


def cve_of(*ids):
    for value in ids:
        if isinstance(value, str) and value.upper().startswith("CVE-"):
            return value
    return None


def first_line(text):
    lines = str(text or "").strip().splitlines()
    return lines[0] if lines else ""


# ---------------------------------------------------------------- SARIF (semgrep, gitleaks, trivy, others)

def message_fields(text):
    """'Key: value' lines in a trivy message -> dict."""
    fields = {}
    for line in str(text or "").splitlines():
        if ":" in line:
            key, value = line.split(":", 1)
            fields.setdefault(key.strip(), value.strip())
    return fields


def sarif_findings(doc, tool, repo, now, root=""):
    found = []
    for run in doc.get("runs") or []:
        rules = ((run.get("tool") or {}).get("driver") or {}).get("rules") or []
        by_id = {r.get("id"): r for r in rules if isinstance(r, dict)}
        for res in run.get("results") or []:
            rule_id = res.get("ruleId") or (res.get("rule") or {}).get("id") or "unknown"
            rule = by_id.get(rule_id)
            index = res.get("ruleIndex")
            if rule is None and isinstance(index, int) and 0 <= index < len(rules):
                rule = rules[index]
            rule = rule or {}
            rule_props = rule.get("properties") or {}
            res_props = res.get("properties") or {}
            text = (res.get("message") or {}).get("text") or ""
            fields = message_fields(text) if tool == "trivy" else {}

            level = res.get("level") or (rule.get("defaultConfiguration") or {}).get("level") or "warning"
            severity = top(
                from_level(level),
                from_score(res_props.get("security-severity")),
                from_score(rule_props.get("security-severity")),
                from_word(fields.get("Severity")),
                *[from_word(tag) for tag in rule_props.get("tags") or []],
            ) or "medium"

            loc = ((res.get("locations") or [{}])[0].get("physicalLocation")) or {}
            path = norm_path((loc.get("artifactLocation") or {}).get("uri"), root)
            region = loc.get("region") or {}
            line = region.get("startLine")
            snippet = (region.get("snippet") or {}).get("text")

            package = installed = fixed = None
            if fields.get("Package"):
                package, installed, fixed = fields["Package"], fields.get("Installed Version"), fields.get("Fixed Version")
            else:
                match = re.search(r"Package '([^'@]+)@([^']+)'", text)
                if match:
                    package, installed = match.group(1), match.group(2)

            if tool == "gitleaks":
                # A live secret is always urgent, and gitleaks' SARIF carries no usable level (it ends up medium),
                # so a leaked secret would never open an issue. Never lower than high.
                severity = top(severity, "high")
                # The secret never leaves this function: no snippet, no scanner message.
                title = f"Hard-coded secret ({rule_id})"
                message = f"gitleaks rule {rule_id} matched a secret. The value is not stored. Rotate the credential."
                snippet = None
            else:
                title = (rule.get("shortDescription") or {}).get("text") or rule.get("name") or first_line(text) or rule_id
                message = text
            found.append(make_finding(
                tool=tool, rule_id=rule_id, severity=severity, title=title, repo=repo, now=now, path=path,
                line=line, message=message, snippet=snippet, package=package, installed_version=installed,
                fixed_version=fixed, cve=cve_of(rule_id)))
    return found


# ---------------------------------------------------------------- osv-scanner JSON

def version_key(version):
    return tuple(int(n) for n in re.findall(r"\d+", str(version)))


def osv_fixed_version(vuln, name):
    """The lowest fixed version listed for this package."""
    fixes = []
    for affected in vuln.get("affected") or []:
        if (affected.get("package") or {}).get("name") not in (None, name):
            continue
        for rng in affected.get("ranges") or []:
            fixes += [e["fixed"] for e in rng.get("events") or [] if e.get("fixed")]
    return min(fixes, key=version_key) if fixes else None


def osv_findings(doc, repo, now, root=""):
    found = []
    for result in doc.get("results") or []:
        manifest = norm_path((result.get("source") or {}).get("path"), root)
        for item in result.get("packages") or []:
            pkg = item.get("package") or {}
            name, version = pkg.get("name"), pkg.get("version")
            scores = {}
            for group in item.get("groups") or []:
                for vid in group.get("ids") or []:
                    scores[vid] = group.get("max_severity")
            for vuln in item.get("vulnerabilities") or []:
                vid = vuln.get("id") or "unknown"
                aliases = vuln.get("aliases") or []
                severity = top(
                    from_word((vuln.get("database_specific") or {}).get("severity")),
                    from_score(scores.get(vid)),
                    *[from_score(scores.get(a)) for a in aliases],
                ) or "medium"
                summary = vuln.get("summary") or first_line(vuln.get("details")) or vid
                found.append(make_finding(
                    tool="osv-scanner", rule_id=vid, severity=severity, title=f"{vid} in {name} {version}",
                    repo=repo, now=now, path=manifest, message=summary, package=name, installed_version=version,
                    fixed_version=osv_fixed_version(vuln, name), cve=cve_of(vid, *aliases)))
    return found


# ---------------------------------------------------------------- imported alerts

def dependabot_findings(alerts, repo, now):
    found = []
    for alert in alerts or []:
        advisory = alert.get("security_advisory") or {}
        vulnerability = alert.get("security_vulnerability") or {}
        dep = alert.get("dependency") or {}
        name = (dep.get("package") or {}).get("name") or (vulnerability.get("package") or {}).get("name")
        advisory_id = advisory.get("ghsa_id") or advisory.get("cve_id") or f"dependabot-{alert.get('number')}"
        severity = top(from_word(advisory.get("severity")), from_word(vulnerability.get("severity"))) or "medium"
        # The alert API does not say which version is installed, so the fingerprint carries an empty version.
        found.append(make_finding(
            tool="dependabot", rule_id=advisory_id, severity=severity, title=f"{advisory_id} in {name}",
            repo=repo, now=now, path=norm_path(dep.get("manifest_path")), message=advisory.get("summary") or "",
            package=name, installed_version=None,
            fixed_version=(vulnerability.get("first_patched_version") or {}).get("identifier"),
            cve=advisory.get("cve_id")))
    return found


def code_scanning_findings(alerts, repo, now):
    found = []
    for alert in alerts or []:
        rule = alert.get("rule") or {}
        instance = alert.get("most_recent_instance") or {}
        location = instance.get("location") or {}
        severity = top(from_word(rule.get("security_severity_level")), from_level(rule.get("severity"))) or "medium"
        rule_id = rule.get("id") or f"alert-{alert.get('number')}"
        found.append(make_finding(
            tool="code-scanning", rule_id=rule_id, severity=severity,
            title=rule.get("description") or rule.get("name") or rule_id, repo=repo, now=now,
            path=norm_path(location.get("path")), line=location.get("start_line"),
            message=(instance.get("message") or {}).get("text") or ""))
    return found


# ---------------------------------------------------------------- path excludes

def glob_regex(pattern):
    """A repo-relative glob as a regex: `**` crosses folders (`**/` also matches no folder), `*` and `?` stay in one."""
    pattern = str(pattern).strip().replace("\\", "/").lstrip("/")
    out, i = [], 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out.append("(?:.*/)?")
            i += 3
        elif pattern.startswith("**", i):
            out.append(".*")
            i += 2
        elif pattern[i] == "*":
            out.append("[^/]*")
            i += 1
        elif pattern[i] == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(pattern[i]))
            i += 1
    return re.compile("".join(out))


def read_ignore_file(root):
    """Globs from <root>/.factory/scan-ignore: one per line, blank lines and # comments skipped."""
    if not root:
        return []
    try:
        with open(os.path.join(root, IGNORE_FILE), encoding="utf-8") as handle:
            lines = handle.read().splitlines()
    except OSError:
        return []
    return [line.strip() for line in lines if line.strip() and not line.strip().startswith("#")]


def exclude_patterns(config, root=""):
    """The configured list (else the default) plus the repo's ignore file."""
    bundles = (config or {}).get("bundles") or {}
    settings = bundles.get("vuln-scan") or bundles.get("vuln_scan") or {}
    configured = settings.get("exclude_paths")
    base = [p for p in configured if isinstance(p, str)] if isinstance(configured, list) else DEFAULT_EXCLUDES
    return list(base) + read_ignore_file(root)


def apply_excludes(findings, patterns):
    """Drop findings whose path matches a glob. A finding without a path is never dropped."""
    regexes = [glob_regex(p) for p in patterns or []]
    return [f for f in findings if not (f["path"] and any(r.fullmatch(f["path"]) for r in regexes))]


# ---------------------------------------------------------------- merge, outputs

def merge(findings):
    """One entry per fingerprint (the highest severity wins), most severe first."""
    by_fp = {}
    for f in findings:
        old = by_fp.get(f["fingerprint"])
        if old is None:
            by_fp[f["fingerprint"]] = f
        else:
            old["severity"] = top(old["severity"], f["severity"])
    return sorted(by_fp.values(), key=lambda f: (-rank(f["severity"]), f["path"] or "", f["line"] or 0, f["fingerprint"]))


def to_sarif(findings):
    """A merged SARIF built from the normalised findings, so redaction holds for everything it contains."""
    runs = {}
    for f in findings:
        run = runs.setdefault(f["tool"], {"tool": {"driver": {"name": f["tool"], "rules": []}}, "results": []})
        rules = run["tool"]["driver"]["rules"]
        if not any(r["id"] == f["rule_id"] for r in rules):
            rules.append({"id": f["rule_id"]})
        result = {
            "ruleId": f["rule_id"],
            "level": SARIF_LEVEL[f["severity"]],
            "message": {"text": f["title"]},
            "partialFingerprints": {"factory/v1": f["fingerprint"]},
            "properties": {"factory-severity": f["severity"], "repo": f["repo"]},
        }
        if f["path"]:
            region = {"startLine": f["line"]} if f["line"] else {}
            result["locations"] = [{"physicalLocation": {"artifactLocation": {"uri": f["path"]}, "region": region}}]
        run["results"].append(result)
    return {"version": "2.1.0", "$schema": "https://json.schemastore.org/sarif-2.1.0.json", "runs": list(runs.values())}


def read_json(path):
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def collect(sarif_dir, repo, now, root="", exclude=None):
    """Normalise everything in sarif_dir; `exclude` is a list of path globs to drop.
    Returns (findings, tools_ok, tool_failures)."""
    findings, tools_ok, failures = [], [], {}
    names = sorted(os.listdir(sarif_dir)) if os.path.isdir(sarif_dir) else []
    for name in names:
        stem, ext = os.path.splitext(name)
        if ext == ".failed":
            with open(os.path.join(sarif_dir, name), encoding="utf-8") as handle:
                failures[stem] = handle.read().strip() or "failed"
    for name in names:
        stem, ext = os.path.splitext(name)
        if ext not in (".sarif", ".json") or stem in failures:
            continue
        try:
            doc = read_json(os.path.join(sarif_dir, name))
        except (OSError, ValueError) as exc:
            failures[stem] = f"unreadable output: {exc}"
            continue
        if not isinstance(doc, dict):
            failures[stem] = "unexpected output"
            continue
        if stem == "alerts":
            for source, tool, build in (("dependabot", "dependabot", dependabot_findings),
                                        ("code_scanning", "code-scanning", code_scanning_findings)):
                if isinstance(doc.get(source), list):  # null means the import was skipped (no access)
                    findings += build(doc[source], repo, now)
                    tools_ok.append(tool)
        elif "runs" in doc:
            findings += sarif_findings(doc, stem, repo, now, root)
            tools_ok.append(stem)
        elif stem == "osv-scanner":
            findings += osv_findings(doc, repo, now, root)
            tools_ok.append(stem)
        else:
            failures[stem] = "not SARIF and not osv-scanner JSON"
    return merge(apply_excludes(findings, exclude)), sorted(tools_ok), failures


def summarise(repo, findings, tools_ok, failures):
    counts = {s: sum(1 for f in findings if f["severity"] == s) for s in reversed(SEVERITIES)}
    parts = ", ".join(f"{n} {s}" for s, n in counts.items() if n) or "none"
    text = f"vuln-scan {repo}: {len(findings)} finding(s) ({parts}) from {', '.join(tools_ok) or 'no tool'}"
    if failures:
        text += "; failed: " + ", ".join(f"{t} ({why})" for t, why in sorted(failures.items()))
    return text


def evidence(f):
    if f["package"]:
        return f"{f['package']}@{f['installed_version'] or '?'}"
    return f"{f['path']}:{f['line'] or 0}"


def build_result(repo, findings, tools_ok, failures, sarif_path):
    return {
        "status": "success" if tools_ok else "needs_human",
        "summary": summarise(repo, findings, tools_ok, failures),
        "outputs": {"repo": repo, "findings": findings, "sarif_path": sarif_path, "tools_ok": tools_ok,
                    "tool_failures": failures},
        "findings": [{"fingerprint": f["fingerprint"], "severity": f["severity"], "title": f["title"],
                      "evidence": evidence(f)} for f in findings],
    }


def main():
    with open(os.environ["INPUT_JSON"], encoding="utf-8") as handle:
        data = json.load(handle)
    out = os.environ["OUTPUT_DIR"]
    os.makedirs(out, exist_ok=True)
    repo = data["repo"]
    now = data.get("now") or now_iso()
    root = data.get("root") or ""
    findings, tools_ok, failures = collect(data["sarif_dir"], repo, now, root,
                                           exclude_patterns(data.get("config"), root))

    sarif_path = os.path.join(out, "merged.sarif")
    with open(sarif_path, "w", encoding="utf-8") as handle:
        json.dump(to_sarif(findings), handle, indent=2)
    with open(os.path.join(out, "scan.json"), "w", encoding="utf-8") as handle:
        json.dump({"repo": repo, "now": now, "tools_ok": tools_ok, "tool_failures": failures, "findings": findings},
                  handle, indent=2)
    result = build_result(repo, findings, tools_ok, failures, sarif_path)
    with open(os.path.join(out, "result.json"), "w", encoding="utf-8") as handle:
        json.dump(result, handle, indent=2)
    print(result["summary"])


if __name__ == "__main__":
    sys.exit(main())
