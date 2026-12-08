#!/usr/bin/env python3
"""test_proof: the new tests prove the slices. They must fail on the base and pass with the change.

Env: RESULT_PATH, WORKSPACE, INPUT_JSON (work item labels). Reads outputs.tests {files, command, criteria}:
  files     the test files the change adds or changes
  command   runs only those tests
  criteria  [{criterion, tests: [test names]}], one entry per acceptance criterion
1. tests must name at least one criterion, each with at least one test (unless the work item has the label `no-test-proof-ok`).
2. `command` passes with the change, then fails when the non-test files are stashed (see base_head.prove).
Exit 0 = ok, 1 = problem (printed). Timeout per run: 20 minutes (FACTORY_COMMAND_TIMEOUT_S overrides).
"""
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base_head import clean_test_files, prove  # noqa: E402  (shared with the bugfix bundle)


def fail(*lines):
    print("test_proof FAILED: " + "\n".join(lines))
    print("PROOF: FAILED, " + lines[0])
    return 1


def main():
    workspace = os.environ.get("WORKSPACE") or os.getcwd()
    try:
        result = json.loads(Path(os.environ["RESULT_PATH"]).read_text(encoding="utf-8"))
        work_item = json.loads(Path(os.environ["INPUT_JSON"]).read_text(encoding="utf-8")).get("work_item") or {}
    except (KeyError, OSError, ValueError) as exc:
        return fail(f"cannot read RESULT_PATH or INPUT_JSON: {exc}")
    if result.get("status") != "success":
        print("test_proof: result is not a success, skipped")
        print("PROOF: skipped, the result is not a success")
        return 0

    tests = (result.get("outputs") or {}).get("tests")
    tests = tests if isinstance(tests, dict) else {}
    files, command, criteria = tests.get("files") or [], tests.get("command"), tests.get("criteria") or []
    if not files or not criteria:
        if "no-test-proof-ok" in (work_item.get("labels") or []):
            print("test_proof: no tests recorded, allowed by the label no-test-proof-ok")
            print("PROOF: no tests recorded, allowed by the label no-test-proof-ok")
            return 0
        return fail("outputs.tests needs files and criteria (criterion -> test names) and the work item has no label no-test-proof-ok.")
    for entry in criteria:
        names = entry.get("tests") if isinstance(entry, dict) else None
        if not isinstance(entry.get("criterion") if isinstance(entry, dict) else None, str) or not isinstance(names, list) or not names:
            return fail("every outputs.tests.criteria entry needs a criterion (text) and a non-empty tests list.")
    if not isinstance(command, str) or not command.strip():
        return fail("outputs.tests.command is missing; give the command that runs only the new tests.")
    files, problem = clean_test_files(workspace, files)
    if problem:
        return fail(problem)

    problems, code = prove(workspace, files, command, noun="new tests", why="so they prove nothing about the new code")
    if problems:
        return fail(*problems)
    print(f"test_proof: ok. Without the change the command fails (exit {code}), with it it passes: {command}")
    print(f"PROOF: {len(criteria)} criteria covered; tests in {', '.join(files)} fail on the base (exit {code}) and pass with the change; command `{command}`")
    return 0


if __name__ == "__main__":
    sys.exit(main())
