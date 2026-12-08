#!/usr/bin/env python3
"""repo_commands: run the repo's own build, test and lint commands in the workspace.

Env: WORKSPACE, INPUT_JSON (its `repo` object has build, test, lint; empty ones are skipped).
Each command runs with `bash -c` and may take up to 20 minutes (FACTORY_COMMAND_TIMEOUT_S overrides, for tests).
Runs all of them, prints which failed, exit 0 = all passed, 1 = at least one failed.
"""
import json
import os
import subprocess
import sys

NAMES = ("build", "test", "lint")


def tail(text, lines=40):
    return "\n".join(text.strip().splitlines()[-lines:])


def run_one(command, workspace, timeout):
    """Return (passed, note, output_tail)."""
    try:
        proc = subprocess.run(["bash", "-c", command], cwd=workspace, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return False, f"timed out after {timeout} s", ""
    return proc.returncode == 0, f"exit {proc.returncode}", tail(proc.stdout + proc.stderr)


def main():
    workspace = os.environ.get("WORKSPACE") or os.getcwd()
    timeout = int(os.environ.get("FACTORY_COMMAND_TIMEOUT_S") or 1200)
    try:
        with open(os.environ["INPUT_JSON"], encoding="utf-8") as f:
            repo = json.load(f).get("repo") or {}
    except (KeyError, OSError, ValueError) as exc:
        print(f"cannot read INPUT_JSON: {exc}")
        return 1
    commands = [(n, repo.get(n)) for n in NAMES if isinstance(repo.get(n), str) and repo.get(n).strip()]
    if not commands:
        print("repo_commands: the repo has no build, test or lint command configured; nothing was run")
        print("PROOF: no build, test or lint command is configured for this repo; nothing was run")
        return 0
    failed = []
    for name, command in commands:
        passed, note, output = run_one(command, workspace, timeout)
        print(f"== {name}: {command} -> {'passed' if passed else 'FAILED'} ({note})")
        if not passed:
            failed.append(name)
            if output:
                print(output)
    ran = "; ".join(f"{n} `{c}`" for n, c in commands)
    if failed:
        print("repo_commands FAILED: " + ", ".join(failed))
        print(f"PROOF: FAILED {', '.join(failed)} (ran {ran})")
        return 1
    print("repo_commands: " + ", ".join(n for n, _ in commands) + " passed")
    print(f"PROOF: passed {ran}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
