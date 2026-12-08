#!/usr/bin/env python3
"""onboard bundle: readiness report for one repo (CONTRACTS.md section 37). Deterministic, no model.

Reads $INPUT_JSON (repo, app, facts_path, sarif_dir; optional root, now, run_url) and writes
$OUTPUT_DIR/result.json, $OUTPUT_DIR/onboarding.json (the report onboard.js writes to factory-data) and
$OUTPUT_DIR/summary.md. The gitleaks output is normalised by the vuln-scan bundle's code, which redacts secret
values, so nothing written here can hold one. Standard library only.
"""
import importlib.util
import json
import os
import sys
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
FAILED_RATIO = 0.3   # more failed runs than this share of the CI history is a warning


def load_vuln_scan():
    """The vuln-scan bundle's main.py under another name (this file is also called main)."""
    path = os.path.join(HERE, "..", "vuln-scan", "main.py")
    spec = importlib.util.spec_from_file_location("vuln_scan_main", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def check(cid, title, status, detail, fix=""):
    return {"id": cid, "title": title, "status": status, "detail": detail, "fix": fix}


# ---------------------------------------------------------------- the checks (pure)

def check_stack(facts):
    stack = facts.get("stack") or {}
    if stack.get("stack"):
        detail = stack["stack"] + (f", build: {stack['build']}" if stack.get("build") else "")
        return check("stack", "Stack", "ok", detail)
    return check("stack", "Stack", "warn", "no stack detected",
                 "Set stack, build and test for this repo in factory.yml.")


def check_tests(facts):
    test = (facts.get("stack") or {}).get("test")
    if test:
        return check("tests", "Test command", "ok", test)
    return check("tests", "Test command", "warn", "no test command found",
                 "Add tests and a test command: the factory proves every change with them.")


def check_ci(facts):
    runs = facts.get("runs") or {}
    if not runs.get("readable"):
        return check("ci", "CI history", "unknown", "workflow runs could not be read",
                     "Give the factory App read access to Actions on this repo.")
    ok, bad = int(runs.get("success") or 0), int(runs.get("failure") or 0)
    total = ok + bad
    if total == 0:
        return check("ci", "CI history", "warn", "no finished runs on the default branch",
                     "Add a CI workflow that builds and tests on every push.")
    detail = f"{ok} of the last {total} runs passed"
    if runs.get("latest") == "failure":
        return check("ci", "CI history", "warn", detail + "; the latest run failed", "Fix the default branch before the factory starts.")
    if bad / total > FAILED_RATIO:
        return check("ci", "CI history", "warn", detail, "Stabilise the tests: a flaky history hides real failures.")
    return check("ci", "CI history", "ok", detail)


def check_protection(facts):
    protection = facts.get("protection") or {}
    if not protection.get("readable"):
        return check("protection", "Branch protection", "unknown", "could not be read",
                     "Check the default branch settings by hand.")
    if protection.get("protected"):
        return check("protection", "Branch protection", "ok", "the default branch is protected")
    return check("protection", "Branch protection", "warn", "the default branch is not protected",
                 "Add a ruleset that requires a pull request and the CI checks.")


def check_codeowners(facts):
    owners = facts.get("codeowners") or {}
    if owners.get("found"):
        return check("codeowners", "CODEOWNERS", "ok", owners.get("path") or "found")
    return check("codeowners", "CODEOWNERS", "warn", "no CODEOWNERS file",
                 "Add .github/CODEOWNERS so reviews reach the right people.")


def check_secrets(findings, tools_ok, failures):
    if "gitleaks" in failures or "gitleaks" not in tools_ok:
        reason = failures.get("gitleaks") or "gitleaks did not run"
        return check("secrets", "Secrets scan", "unknown", f"not completed: {reason}", "Run onboard again.")
    if findings:
        return check("secrets", "Secrets scan", "blocked", f"{len(findings)} possible secret(s) found; values are not stored",
                     "Rotate each secret, remove it from the code and the history, then run onboard again.")
    return check("secrets", "Secrets scan", "ok", "no secrets found")


def overall(checks):
    statuses = {c["status"] for c in checks}
    if "blocked" in statuses:
        return "blocked"
    return "attention" if statuses & {"warn", "unknown"} else "ready"


def build_report(repo, app, facts, findings, tools_ok, failures, now, run_url=""):
    checks = [check_secrets(findings, tools_ok, failures), check_stack(facts), check_tests(facts), check_ci(facts),
              check_protection(facts), check_codeowners(facts)]
    return {
        "version": 1,
        "repo": repo,
        "app": app,
        "generated_at": now,
        "run_url": run_url,
        "status": overall(checks),
        "default_branch": facts.get("default_branch") or "",
        "stack": facts.get("stack") or {},
        "checks": checks,
        "secret_findings": [
            {"fingerprint": f["fingerprint"], "rule_id": f["rule_id"], "path": f["path"], "line": f["line"], "severity": f["severity"]}
            for f in findings
        ],
    }


def render_summary(report):
    def cell(text):
        return str(text or "").replace("|", "\\|").replace("\n", " ")
    lines = [f"### Onboarding: {report['repo']} (app {report['app']})", "", f"Status: **{report['status']}**", "",
             "| Check | Status | Detail | How to fix |", "|---|---|---|---|"]
    for c in report["checks"]:
        lines.append(f"| {cell(c['title'])} | {c['status']} | {cell(c['detail'])} | {cell(c['fix'])} |")
    if report["secret_findings"]:
        lines += ["", "Possible secrets (values are never shown):", ""]
        for f in report["secret_findings"]:
            lines.append(f"- `{f['path']}` line {f['line']} ({f['rule_id']})")
    return "\n".join(lines) + "\n"


def build_result(report, findings):
    blocked = report["status"] == "blocked"
    counts = {s: sum(1 for c in report["checks"] if c["status"] == s) for s in ("ok", "warn", "unknown", "blocked")}
    summary = (f"{report['repo']} is {report['status']}: {counts['ok']} ok, {counts['warn']} to improve, "
               f"{counts['unknown']} unknown, {counts['blocked']} blocking.")
    result = {
        "status": "needs_human" if blocked else "success",
        "summary": summary,
        "outputs": {"onboarding": report["status"], "repo": report["repo"], "app": report["app"]},
        "checks": [{"name": c["title"], "passed": c["status"] == "ok", "detail": c["detail"]} for c in report["checks"]],
    }
    if blocked:
        result["questions"] = ["Rotate and remove the leaked secret(s), then run onboard again."]
        result["findings"] = [
            {"fingerprint": f["fingerprint"], "severity": f["severity"], "title": f["title"],
             "evidence": {"path": f["path"], "line": f["line"], "rule_id": f["rule_id"]}}
            for f in findings
        ]
    return result


def main():
    with open(os.environ["INPUT_JSON"], encoding="utf-8") as handle:
        data = json.load(handle)
    with open(data["facts_path"], encoding="utf-8") as handle:
        facts = json.load(handle)
    out = os.environ["OUTPUT_DIR"]
    os.makedirs(out, exist_ok=True)
    now = data.get("now") or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    scan = load_vuln_scan()
    root = data.get("root") or ""
    # The same ignore rules as vuln-scan: the default fixture paths and the repo's .factory/scan-ignore.
    findings, tools_ok, failures = scan.collect(data["sarif_dir"], data["repo"], now, root,
                                                scan.exclude_patterns(data.get("config"), root))
    findings = [f for f in findings if f["tool"] == "gitleaks"]
    report = build_report(data["repo"], data["app"], facts, findings, tools_ok, failures, now, data.get("run_url") or "")
    with open(os.path.join(out, "onboarding.json"), "w", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2)
    with open(os.path.join(out, "summary.md"), "w", encoding="utf-8") as handle:
        handle.write(render_summary(report))
    result = build_result(report, findings)
    with open(os.path.join(out, "result.json"), "w", encoding="utf-8") as handle:
        json.dump(result, handle, indent=2)
    print(result["summary"])


if __name__ == "__main__":
    sys.exit(main())
