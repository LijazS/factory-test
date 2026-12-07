#!/usr/bin/env python3
"""slop_guard: run the slop-guard bundle's deterministic rules on the workspace diff.

A thin wrapper: runs ../../slop-guard/rules.py (relative to this file) with the current env (WORKSPACE,
optional BASE_SHA) and passes its output and exit code through. If that file is not there, it passes.
"""
import subprocess
import sys
from pathlib import Path

import os
# The engine copy of slop-guard (also for client-overridden bundles); falls back to the sibling bundle.
_ENGINE = os.environ.get("ENGINE_PATH")
RULES = (Path(_ENGINE) / "bundles" / "slop-guard" / "rules.py") if _ENGINE and (Path(_ENGINE) / "bundles" / "slop-guard" / "rules.py").is_file() \
    else Path(__file__).resolve().parents[2] / "slop-guard" / "rules.py"


def main():
    if not RULES.is_file():
        print("slop-guard not found (set ENGINE_PATH); refusing to pass without it")
        print("PROOF: slop-guard missing, check failed")
        return 1
    return subprocess.run([sys.executable, str(RULES)]).returncode


if __name__ == "__main__":
    sys.exit(main())
