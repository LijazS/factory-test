"""Check the review result: valid verdict, a body, well-formed findings, and a verdict that fits them.

Env: RESULT_PATH. Skipped when the agent did not return success. Exit 1 on any problem.
"""
import json
import os
import sys

VERDICTS = ("approve", "comment", "request_changes")
SEVERITIES = ("low", "medium", "high")


def problems_for(result):
    """Return a list of problems for a success result."""
    outputs = result.get("outputs")
    if not isinstance(outputs, dict):
        return ["outputs is missing"]
    problems = []
    verdict = outputs.get("verdict")
    if verdict not in VERDICTS:
        problems.append(f"outputs.verdict must be one of {', '.join(VERDICTS)}, got {verdict!r}")
    body = outputs.get("review_body")
    if not isinstance(body, str) or not body.strip():
        problems.append("outputs.review_body must be a non-empty string")
    findings = outputs.get("findings")
    if not isinstance(findings, list):
        problems.append("outputs.findings must be a list (empty when there are none)")
        return problems
    for i, finding in enumerate(findings):
        where = f"findings[{i}]"
        if not isinstance(finding, dict):
            problems.append(f"{where} must be an object")
            continue
        if not isinstance(finding.get("path"), str) or not finding["path"].strip():
            problems.append(f"{where}.path must be a non-empty string")
        line = finding.get("line")
        if line is not None and (not isinstance(line, int) or isinstance(line, bool) or line < 1):
            problems.append(f"{where}.line must be a positive integer or null")
        if finding.get("severity") not in SEVERITIES:
            problems.append(f"{where}.severity must be one of {', '.join(SEVERITIES)}")
        if not isinstance(finding.get("message"), str) or not finding["message"].strip():
            problems.append(f"{where}.message must be a non-empty string")
    severities = [f.get("severity") for f in findings if isinstance(f, dict)]
    if verdict == "request_changes" and not findings:
        problems.append("request_changes needs at least one finding")
    if verdict == "approve" and "high" in severities:
        problems.append("approve cannot come with a high severity finding")
    return problems


def main():
    try:
        result = json.load(open(os.environ["RESULT_PATH"], encoding="utf-8"))
    except (KeyError, OSError, ValueError) as exc:
        print(f"cannot read result: {exc}")
        return 1
    if not isinstance(result, dict) or result.get("status") != "success":
        print("skipped: result is not success")
        print("PROOF: skipped, the result is not a success")
        return 0
    problems = problems_for(result)
    for problem in problems:
        print(problem)
    if problems:
        print(f"PROOF: FAILED, {problems[0]}")
        return 1
    print("review result ok")
    outputs = result["outputs"]
    print(f"PROOF: review result is valid: verdict {outputs['verdict']}, {len(outputs['findings'])} finding(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
