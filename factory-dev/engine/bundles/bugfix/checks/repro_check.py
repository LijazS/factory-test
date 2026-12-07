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
import subprocess
import sys
from pathlib import Path

SKIP_FOLDERS = ("/.claude/", "/__pycache__/")


def fail(*lines):
    print("repro_check FAILED: " + "\n".join(lines))
    print("PROOF: FAILED, " + lines[0])
    return 1


def git(workspace, *args):
    env = dict(os.environ)
    for key in ("GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME"):
        env.setdefault(key, "factory")
    for key in ("GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL"):
        env.setdefault(key, "factory@example.invalid")
    return subprocess.run(["git", "-C", str(workspace), *args], capture_output=True, text=True, env=env)


def changed_files(workspace):
    """Paths changed against HEAD (modified, deleted, untracked), without .claude/ and bytecode folders."""
    proc = git(workspace, "status", "--porcelain", "-z", "-uall")
    if proc.returncode != 0:
        raise RuntimeError("git status failed: " + proc.stderr.strip())
    fields, paths, i = proc.stdout.split("\0"), [], 0
    while i < len(fields):
        entry = fields[i]
        i += 1
        if len(entry) < 4:
            continue
        paths.append(entry[3:])
        if entry[0] in "RC":
            i += 1
    return [p for p in paths if not any(folder in "/" + p for folder in SKIP_FOLDERS)]


def run_command(command, workspace):
    """Run the repro command. Return (exit code, last lines of output)."""
    timeout = int(os.environ.get("FACTORY_COMMAND_TIMEOUT_S") or 1200)
    proc = subprocess.run(["bash", "-c", command], cwd=str(workspace), capture_output=True, text=True, timeout=timeout)
    return proc.returncode, "\n".join((proc.stdout + proc.stderr).strip().splitlines()[-8:])


def clean_test_files(workspace, test_files):
    """Return (normalised paths, problem or None)."""
    root = Path(workspace).resolve()
    out = []
    for item in test_files:
        if not isinstance(item, str) or not item.strip():
            return [], "test_files must be a list of paths"
        path = (root / item).resolve()
        if root != path and root not in path.parents:
            return [], f"test file '{item}' is outside the workspace"
        if not path.is_file():
            return [], f"test file '{item}' does not exist"
        out.append(path.relative_to(root).as_posix())
    return out, None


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

    try:
        changed = changed_files(workspace)
    except RuntimeError as exc:
        return fail(str(exc))
    if not any(f in changed for f in test_files):
        return fail("none of the repro test files is new or changed, so the test cannot be a new reproduction: " + ", ".join(test_files))
    fix_files = [f for f in changed if f not in test_files]
    if not fix_files:
        return fail("only test files changed; there is no fix to check.")

    code, output = run_command(command, workspace)
    if code != 0:
        return fail(f"the repro command does not pass with the fix (exit {code}): {command}", output)

    before = git(workspace, "stash", "list").stdout.count("\n")
    stash = git(workspace, "stash", "push", "-u", "-m", "factory-repro-check", "--", *fix_files)
    if stash.returncode != 0 or git(workspace, "stash", "list").stdout.count("\n") == before:
        return fail("could not stash the non-test changes: " + (stash.stderr or stash.stdout).strip())
    error = None
    try:
        code, output = run_command(command, workspace)
    except Exception as exc:  # timeout or anything else: still restore the workspace below
        error = f"running the repro command without the fix failed: {type(exc).__name__}: {exc}"
    finally:
        pop = git(workspace, "stash", "pop")
        if pop.returncode != 0:
            return fail("could not restore the workspace; the fix is still in `git stash list` (factory-repro-check): "
                        + (pop.stderr or pop.stdout).strip())
    if error:
        return fail(error)
    if code == 0:
        return fail("the repro test does not fail without the fix, so it does not reproduce the bug: " + command, output)
    print(f"repro_check: ok. Without the fix the command fails (exit {code}), with the fix it passes: {command}")
    print(f"PROOF: repro test {', '.join(test_files)} fails without the fix (exit {code}) and passes with it; command `{command}`")
    return 0


if __name__ == "__main__":
    sys.exit(main())
