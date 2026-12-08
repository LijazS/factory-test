#!/usr/bin/env python3
"""repro_check: prove the bug fix. The repro test must fail without the fix and pass with it.

Env: RESULT_PATH, WORKSPACE, INPUT_JSON (work item labels). Reads outputs.repro {test_files, command}.
1. test_files must not be empty (unless the work item has the label `no-repro-ok`).
2. `command` runs in WORKSPACE with the fix: it must pass.
3. Every changed file that is not a test file is stashed (`git stash push -u`), `command` runs again:
   it must fail. The stash is always popped again, even on errors.
A result with outputs.not_in_repo true (the bug lives in another repo of the app) passes.
Exit 0 = ok, 1 = problem (printed). Command timeout: 20 minutes (FACTORY_COMMAND_TIMEOUT_S overrides).
"""
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base_head import clean_test_files, prove  # noqa: E402  (shared with the dev bundle)


def fail(*lines):
    print("repro_check FAILED: " + "\n".join(lines))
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
        print("repro_check: result is not a success, skipped")
        print("PROOF: skipped, the result is not a success")
        return 0

    if (result.get("outputs") or {}).get("not_in_repo") is True:
        print("repro_check: the bug is not in this repo (outputs.not_in_repo), nothing to prove here")
        print("PROOF: the bug is not in this repo, no repro test needed here")
        return 0

    repro = (result.get("outputs") or {}).get("repro")
    repro = repro if isinstance(repro, dict) else {}
    test_files, command = repro.get("test_files") or [], repro.get("command")
    if not test_files:
        if "no-repro-ok" in (work_item.get("labels") or []):
            print("repro_check: no repro test, allowed by the label no-repro-ok")
            print("PROOF: no repro test, allowed by the label no-repro-ok")
            return 0
        return fail("no repro test: outputs.repro.test_files is empty and the work item has no label no-repro-ok.")
    if not isinstance(command, str) or not command.strip():
        return fail("outputs.repro.command is missing; give the command that runs the repro test.")
    test_files, problem = clean_test_files(workspace, test_files)
    if problem:
        return fail(problem)

    problems, code = prove(workspace, test_files, command)
    if problems:
        return fail(*problems)
    print(f"repro_check: ok. Without the fix the command fails (exit {code}), with the fix it passes: {command}")
    print(f"PROOF: repro test {', '.join(test_files)} fails without the fix (exit {code}) and passes with it; command `{command}`")
    return 0


if __name__ == "__main__":
    sys.exit(main())
