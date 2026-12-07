#!/usr/bin/env python3
"""holdout_check: the starter hidden tests are where the holdout repo expects them.

Env: OUTPUT_DIR, RESULT_PATH, INPUT_JSON (app.name and repo.name give the folder holdout/<app>/<repo-name>/).
Passes when, for a success result:
- OUTPUT_DIR/holdout/<app>/<repo-name>/run.sh exists, is not empty, mentions APP_DIR and passes `bash -n`;
- there is at least one other file in that folder, and nothing else exists under OUTPUT_DIR/holdout;
- no symlinks, at most 50 files and 1 MB in total.
Exit 0 = ok, 1 = problem (printed).
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

MAX_FILES = 50
MAX_BYTES = 1024 * 1024
SAFE_NAME = re.compile(r"^[A-Za-z0-9_.-]+$")


def fail(*lines):
    print("holdout_check FAILED: " + "\n".join(lines))
    print("PROOF: FAILED, " + lines[0])
    return 1


def main():
    try:
        out_dir = Path(os.environ["OUTPUT_DIR"])
        result = json.loads(Path(os.environ["RESULT_PATH"]).read_text(encoding="utf-8"))
        data = json.loads(Path(os.environ["INPUT_JSON"]).read_text(encoding="utf-8"))
    except (KeyError, OSError, ValueError) as exc:
        return fail(f"cannot read OUTPUT_DIR, RESULT_PATH or INPUT_JSON: {exc}")
    if result.get("status") != "success":
        print("holdout_check: result is not a success, skipped")
        print("PROOF: skipped, the result is not a success")
        return 0

    app = str((data.get("app") or {}).get("name") or "")
    repo = str((data.get("repo") or {}).get("name") or "").split("/")[-1]
    if not SAFE_NAME.match(app) or not SAFE_NAME.match(repo) or app in (".", "..") or repo in (".", ".."):
        return fail(f"the app name '{app}' and repo name '{repo}' cannot be used as folder names")
    root = out_dir / "holdout"
    folder = root / app / repo
    if not folder.is_dir():
        return fail(f"no tests found: expected the folder {folder.relative_to(out_dir)}/")

    files = [p for p in root.rglob("*") if not p.is_dir()]
    if any(p.is_symlink() for p in root.rglob("*")):
        return fail("symlinks are not allowed in the holdout tests")
    outside = [p for p in files if folder not in p.parents]
    if outside:
        return fail("files outside holdout/%s/%s/: %s" % (app, repo, ", ".join(str(p.relative_to(root)) for p in outside[:5])))
    if len(files) > MAX_FILES or sum(p.stat().st_size for p in files) > MAX_BYTES:
        return fail(f"too many or too large files (limit {MAX_FILES} files, 1 MB)")

    run_sh = folder / "run.sh"
    if not run_sh.is_file() or not run_sh.read_text(encoding="utf-8", errors="replace").strip():
        return fail(f"run.sh is missing or empty in {folder.relative_to(out_dir)}/")
    if "APP_DIR" not in run_sh.read_text(encoding="utf-8", errors="replace"):
        return fail("run.sh does not use APP_DIR, so it cannot test the pull request checkout")
    syntax = subprocess.run(["bash", "-n", str(run_sh)], capture_output=True, text=True)
    if syntax.returncode != 0:
        return fail("run.sh has a syntax error: " + syntax.stderr.strip()[:300])
    if len(files) < 2:
        return fail("run.sh is the only file; write the test files it runs")
    print(f"holdout_check: ok, {len(files)} files in holdout/{app}/{repo}/")
    print(f"PROOF: {len(files)} hidden test files in holdout/{app}/{repo}/, run.sh uses APP_DIR and has valid syntax")
    return 0


if __name__ == "__main__":
    sys.exit(main())
