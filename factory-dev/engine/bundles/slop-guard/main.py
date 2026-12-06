#!/usr/bin/env python3
"""slop-guard bundle entry (script runtime): run the deterministic rules on the workspace.

Reads $INPUT_JSON (optional config.policies.limits), $WORKSPACE and optional $BASE_SHA,
writes $OUTPUT_DIR/result.json. Rules live in rules.py; they are documented in README.md.
"""
import hashlib
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rules  # found through the sys.path entry above


def fingerprint(finding):
    raw = f"{finding.rule}\n{finding.path}\n{finding.text or finding.message}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


def build_result(findings, stats):
    blocking = [f for f in findings if f.blocking]
    warnings = [f for f in findings if not f.blocking]
    by_rule = {}
    for f in blocking:
        by_rule[f.rule] = by_rule.get(f.rule, 0) + 1
    detail = ", ".join(f"{rule}: {count}" for rule, count in sorted(by_rule.items()))
    summary = (f"slop-guard: {len(blocking)} blocking finding(s), {len(warnings)} warning(s) "
               f"in {stats['files']} changed file(s), {stats['lines']} changed line(s)")
    if detail:
        summary += f" ({detail})"

    seen = set()
    items = []
    for f in findings:
        key = fingerprint(f)
        if key in seen:
            continue
        seen.add(key)
        items.append({
            "fingerprint": key,
            "severity": "high" if f.blocking else "low",
            "title": f"[{f.rule}] {f.message}",
            "evidence": f"{f.path}:{f.line}",
        })
    per_1000 = round(len(findings) * 1000 / stats["lines"], 2) if stats["lines"] else 0
    return {
        "status": "needs_human" if blocking else "success",
        "summary": summary,
        "findings": items,
        "checks": [{"name": "slop-guard", "passed": not blocking, "detail": summary}],
        "metrics": {"slop_per_1000_lines": per_1000},
    }


def main():
    with open(os.environ["INPUT_JSON"]) as f:
        data = json.load(f)
    limits = (((data.get("config") or {}).get("policies") or {}).get("limits")) or None
    workspace = os.environ.get("WORKSPACE") or os.getcwd()
    base = os.environ.get("BASE_SHA") or None
    try:
        findings, stats = rules.analyze(workspace, base, limits)
        result = build_result(findings, stats)
        for finding in findings:
            print(finding)
    except rules.GitError as err:
        result = {"status": "failed", "summary": f"slop-guard could not read the change: {err}"}

    out_dir = os.environ["OUTPUT_DIR"]
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "result.json"), "w") as f:
        json.dump(result, f, indent=2)


if __name__ == "__main__":
    main()
