#!/usr/bin/env python3
"""base_head: shared by repro_check (bugfix) and test_proof (dev). Identical copy in both bundles' checks/ folders.

prove(workspace, test_files, command) shows that a test command fails on the base and passes with the change:
the files that are not tests are stashed (`git stash push -u`), the command runs again and must fail; the stash is
always popped again, even on errors. Returns (problem lines or None, exit code of the run without the change).
"""
import os
import subprocess
from pathlib import Path

SKIP_FOLDERS = ("/.claude/", "/__pycache__/")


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


def prove(workspace, test_files, command, noun="repro test", why="so it does not reproduce the bug"):
    """Return (problems, code). problems is None when the command passes with the change and fails without it."""
    try:
        changed = changed_files(workspace)
    except RuntimeError as exc:
        return [str(exc)], None
    if not any(f in changed for f in test_files):
        return [f"none of the {noun} files is new or changed, so the test cannot be a new reproduction: " + ", ".join(test_files)], None
    fix_files = [f for f in changed if f not in test_files]
    if not fix_files:
        return ["only test files changed; there is no fix to check."], None

    code, output = run_command(command, workspace)
    if code != 0:
        return [f"the {noun} command does not pass with the fix (exit {code}): {command}", output], None

    before = git(workspace, "stash", "list").stdout.count("\n")
    stash = git(workspace, "stash", "push", "-u", "-m", "factory-repro-check", "--", *fix_files)
    if stash.returncode != 0 or git(workspace, "stash", "list").stdout.count("\n") == before:
        return ["could not stash the non-test changes: " + (stash.stderr or stash.stdout).strip()], None
    error = None
    try:
        code, output = run_command(command, workspace)
    except Exception as exc:  # timeout or anything else: still restore the workspace below
        error = f"running the {noun} command without the fix failed: {type(exc).__name__}: {exc}"
    finally:
        pop = git(workspace, "stash", "pop")
        if pop.returncode != 0:
            return ["could not restore the workspace; the fix is still in `git stash list` (factory-repro-check): "
                    + (pop.stderr or pop.stdout).strip()], None
    if error:
        return [error], None
    if code == 0:
        return [f"the {noun} does not fail without the fix, {why}: " + command, output], None
    return None, code
