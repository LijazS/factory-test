"""Check the investigate result: an analysis, evidence, and at most 3 runbook names that exist in ops.runbooks.

Env: RESULT_PATH, INPUT_JSON (its `runbooks` list, built from factory.yml, is the set of names that exist).
Skipped when the agent did not return success. Exit 1 on any problem.
"""
import json
import os
import sys

MAX_RUNBOOKS = 3


def known_names(input_data):
    names = set()
    for entry in input_data.get("runbooks") or []:
        if isinstance(entry, dict) and isinstance(entry.get("name"), str):
            names.add(entry["name"])
    return names


def problems_for(result, known):
    """Return a list of problems for a success result."""
    outputs = result.get("outputs")
    if not isinstance(outputs, dict):
        return ["outputs is missing"]
    problems = []
    analysis = outputs.get("analysis")
    if not isinstance(analysis, str) or not analysis.strip():
        problems.append("outputs.analysis must be a non-empty string")
    evidence = outputs.get("evidence")
    if not isinstance(evidence, list) or not evidence:
        problems.append("outputs.evidence must be a list with at least one entry")
    else:
        for i, entry in enumerate(evidence):
            if not isinstance(entry, dict):
                problems.append(f"evidence[{i}] must be an object")
                continue
            for key in ("source", "detail"):
                if not isinstance(entry.get(key), str) or not entry[key].strip():
                    problems.append(f"evidence[{i}].{key} must be a non-empty string")
    names = outputs.get("runbooks")
    if not isinstance(names, list) or not all(isinstance(n, str) for n in names):
        problems.append("outputs.runbooks must be a list of runbook names (empty when none fits)")
        return problems
    if len(names) > MAX_RUNBOOKS:
        problems.append(f"at most {MAX_RUNBOOKS} runbooks may be suggested, got {len(names)}")
    if len(set(names)) != len(names):
        problems.append("a runbook is suggested twice")
    for name in names:
        if name not in known:
            problems.append(f"runbook '{name}' does not exist in ops.runbooks")
    return problems


def main():
    try:
        result = json.load(open(os.environ["RESULT_PATH"], encoding="utf-8"))
        input_data = json.load(open(os.environ["INPUT_JSON"], encoding="utf-8"))
    except (KeyError, OSError, ValueError) as exc:
        print(f"cannot read result or input: {exc}")
        return 1
    if not isinstance(result, dict) or result.get("status") != "success":
        print("skipped: result is not success")
        print("PROOF: skipped, the result is not a success")
        return 0
    problems = problems_for(result, known_names(input_data))
    for problem in problems:
        print(problem)
    if problems:
        print(f"PROOF: FAILED, {problems[0]}")
        return 1
    outputs = result["outputs"]
    print("investigate result ok")
    print(f"PROOF: analysis has {len(outputs['evidence'])} evidence entries and {len(outputs['runbooks'])} suggested runbook(s), all configured")
    return 0


if __name__ == "__main__":
    sys.exit(main())
