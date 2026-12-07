"""Pack what an agent job produced into one small folder for the publish job (CONTRACTS.md section 11, N1).

Runs at the end of the `agent` job. That job runs agent-written code, so everything it writes here is untrusted: the
publish job validates every field again (verify_leg.py) and never trusts a claim. The folder holds exactly three files:

  leg.json       the leg's facts (stop reason, parent sha, title, slug, bundle name ...)
  result.json    the runner's final result (only when the bundle ran)
  changes.patch  `git diff --binary` of the workspace against PARENT_SHA (only when the bundle ran)

Nothing else is copied: no workspace files, no run folder, no environment.
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

LEG_VERSION = 1
MAX_RESULT_BYTES = 1024 * 1024
# Never part of a pull request: the agent's own config (the runner removes the first two before an agent runs) and the
# read-only copy of the factory repo's spec that a build leg in another repo gets.
EXCLUDED = (".claude", ".mcp.json", ".factory-spec")


def build_patch(workspace, parent_sha):
    """Return the binary patch of every change in `workspace` against `parent_sha`, untracked files included."""
    base = ["git", "-C", str(workspace), "-c", "core.fsmonitor=false", "-c", "core.quotepath=off"]
    spec = ["--", "."] + [f":(exclude,top){name}" for name in EXCLUDED]
    subprocess.run(base + ["add", "-A", *spec], check=True, capture_output=True)
    proc = subprocess.run(
        base + ["diff", "--cached", "--binary", "--full-index", "--no-renames", "--no-color", "--no-ext-diff",
                "--no-textconv", parent_sha, *spec],
        check=True, capture_output=True)
    return proc.stdout


def bundle_info(env):
    """The {name, version, runtime, model} the runner wrote to <RUN_ROOT>/<bundle name>/input.json, or {}."""
    name = (re.match(r"^core/([a-z0-9][a-z0-9-]*)@\d+$", env.get("BUNDLE", "")) or [None, ""])[1]
    if not name or not env.get("RUN_ROOT"):
        return {}
    try:
        data = json.loads((Path(env["RUN_ROOT"]) / name / "input.json").read_text(encoding="utf-8"))
        info = data.get("bundle")
        return info if isinstance(info, dict) else {}
    except (OSError, ValueError, AttributeError):
        return {}


def export(env, out_dir):
    """Write the three files into out_dir from the step's environment. Return the leg dict."""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    proceed = env.get("PROCEED") == "true"
    leg = {
        "version": LEG_VERSION,
        "index": int(env.get("INDEX") or 0),
        "proceed": proceed,
        "stop": {
            "message": env.get("STOP_MESSAGE", ""),
            "stage": env.get("STOP_STAGE", ""),
            "needs_human": env.get("STOP_LABELS", "") == "stage:needs-human",
        },
        "prepared": env.get("PREPARED") == "success",
        "parent_sha": env.get("PARENT_SHA", ""),
        "title": env.get("TITLE", ""),
        "type": env.get("TYPE", ""),
        "slug": env.get("SLUG", ""),
        "spec_dir": env.get("SPEC_DIR", ""),
        "kind": env.get("KIND", ""),
        "bundle": bundle_info(env) if proceed else {},
        "has_result": False,
        "has_patch": False,
    }
    result_path = Path(env.get("RESULT_PATH", "")) if env.get("RESULT_PATH") else None
    if proceed and result_path and result_path.is_file() and result_path.stat().st_size <= MAX_RESULT_BYTES:
        (out / "result.json").write_bytes(result_path.read_bytes())
        leg["has_result"] = True
        workspace, parent = env.get("WORKSPACE", ""), leg["parent_sha"]
        if workspace and parent:
            try:
                (out / "changes.patch").write_bytes(build_patch(workspace, parent))
                leg["has_patch"] = True
            except (OSError, subprocess.CalledProcessError) as exc:
                print(f"::warning::Could not write the patch: {exc}")
    (out / "leg.json").write_text(json.dumps(leg), encoding="utf-8")
    return leg


def main():
    leg = export(os.environ, os.environ["LEG_OUT"])
    print(f"exported leg {leg['index']}: proceed={leg['proceed']} result={leg['has_result']} patch={leg['has_patch']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
