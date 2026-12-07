#!/usr/bin/env python3
"""poc_check: prove the fix of a pen-test finding. The new PoC test must fail without the fix and pass with it.

Env: RESULT_PATH, WORKSPACE, INPUT_JSON (its `finding`). Reads outputs.poc_test {test_files, command}.
Only runs for a pen-test finding (finding.tool is "pentest"); any other finding is skipped, rescan_check proves those.
1. test_files must not be empty, must exist, and at least one must be new or changed.
2. A test file must not name the finding's target host: the test runs the app locally and never calls the live target.
3. `command` runs in WORKSPACE with the fix: it must pass.
4. Every changed file that is not a test file is stashed (`git stash push -u`), `command` runs again:
   it must fail. The stash is always popped again, even on errors.
Exit 0 = ok, 1 = problem (printed). Command timeout: 20 minutes (FACTORY_COMMAND_TIMEOUT_S overrides).
"""
import json
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse

SKIP_FOLDERS = ("/.claude/", "/__pycache__/")
LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1", "")


def fail(*lines):
    print("poc_check FAILED: " + "\n".join(lines))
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
    """Run the PoC test command. Return (exit code, last lines of output)."""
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


def target_host(finding):
    """Host of the finding's target ("https://shop.example.com/api" or "shop.example.com"), lowercase; "" when unknown."""
    target = str(finding.get("target") or "").strip()
    host = urlparse(target if "//" in target else "//" + target).hostname
    return (host or "").lower()


def names_live_target(workspace, test_files, host):
    """The first test file that mentions the target host, or None. Local hosts are fine."""
    if host in LOCAL_HOSTS:
        return None
    for rel in test_files:
        text = (Path(workspace) / rel).read_text(encoding="utf-8", errors="replace").lower()
        if host in text:
            return rel
    return None


def main():
    workspace = os.environ.get("WORKSPACE") or os.getcwd()
    try:
        result = json.loads(Path(os.environ["RESULT_PATH"]).read_text(encoding="utf-8"))
        data = json.loads(Path(os.environ["INPUT_JSON"]).read_text(encoding="utf-8"))
    except (KeyError, OSError, ValueError) as exc:
        return fail(f"cannot read RESULT_PATH or INPUT_JSON: {exc}")
    if result.get("status") != "success":
        print("poc_check: result is not a success, skipped")
        print("PROOF: skipped, the result is not a success")
        return 0
    finding = data.get("finding")
    finding = finding if isinstance(finding, dict) else {}
    if finding.get("tool") != "pentest":
        print("poc_check: not a pen-test finding, skipped")
        print("PROOF: skipped, not a pen-test finding")
        return 0

    poc = (result.get("outputs") or {}).get("poc_test")
    poc = poc if isinstance(poc, dict) else {}
    test_files, command = poc.get("test_files") or [], poc.get("command")
    if not test_files:
        return fail("no PoC test: outputs.poc_test.test_files is empty. Turn the PoC into an automated test, or return needs_human.")
    if not isinstance(command, str) or not command.strip():
        return fail("outputs.poc_test.command is missing; give the command that runs the PoC test.")
    test_files, problem = clean_test_files(workspace, test_files)
    if problem:
        return fail(problem)
    live = names_live_target(workspace, test_files, target_host(finding))
    if live:
        return fail(f"the test {live} names the live target host; run the app locally and test against it instead.")

    try:
        changed = changed_files(workspace)
    except RuntimeError as exc:
        return fail(str(exc))
    if not any(f in changed for f in test_files):
        return fail("none of the PoC test files is new or changed, so the test is not a new regression test: " + ", ".join(test_files))
    fix_files = [f for f in changed if f not in test_files]
    if not fix_files:
        return fail("only test files changed; there is no fix to check.")

    code, output = run_command(command, workspace)
    if code != 0:
        return fail(f"the PoC test does not pass with the fix (exit {code}): {command}", output)

    before = git(workspace, "stash", "list").stdout.count("\n")
    stash = git(workspace, "stash", "push", "-u", "-m", "factory-poc-check", "--", *fix_files)
    if stash.returncode != 0 or git(workspace, "stash", "list").stdout.count("\n") == before:
        return fail("could not stash the non-test changes: " + (stash.stderr or stash.stdout).strip())
    error = None
    try:
        code, output = run_command(command, workspace)
    except Exception as exc:  # timeout or anything else: still restore the workspace below
        error = f"running the PoC test without the fix failed: {type(exc).__name__}: {exc}"
    finally:
        pop = git(workspace, "stash", "pop")
        if pop.returncode != 0:
            return fail("could not restore the workspace; the fix is still in `git stash list` (factory-poc-check): "
                        + (pop.stderr or pop.stdout).strip())
    if error:
        return fail(error)
    if code == 0:
        return fail("the PoC test does not fail without the fix, so it does not reproduce the exploit: " + command, output)
    print(f"poc_check: ok. Without the fix the command fails (exit {code}), with the fix it passes: {command}")
    print(f"PROOF: PoC test {', '.join(test_files)} for finding {finding.get('fingerprint')} fails without the fix (exit {code}) and passes with it; command `{command}`")
    return 0


if __name__ == "__main__":
    sys.exit(main())
