"""Check what an agent job handed over, in the publish job (CONTRACTS.md section 11, N1).

The agent job ran agent-written code, so its artifact is untrusted input: every field is validated here, the patch
is applied to a clean checkout of the parent commit, and the bundle's own limits (deny_paths, never_edit, max files and
lines) are enforced again with the engine's code from the default branch. Two commands:

  inspect  read leg.json and result.json from LEG_DIR, validate them, write the clean result to OUT_DIR
  apply    check PARENT_SHA, apply changes.patch to the clean checkout WORKSPACE, enforce the limits

Both write step outputs to $GITHUB_OUTPUT (and print them). Nothing here reads a claim from the artifact that it can
work out for itself: the bundle, the config and the limits come from the publish job's own environment.
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import runner  # noqa: E402  (the engine's own runner: same limits code the agent job used)

MAX_LEG_BYTES = 256 * 1024
MAX_RESULT_BYTES = 1024 * 1024
MAX_PATCH_BYTES = 30 * 1024 * 1024
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
SLUG_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
SPEC_DIR_RE = re.compile(r"^specs/[0-9]{4}-[a-z0-9-]+$")
TYPE_RE = re.compile(r"^[a-z][a-z-]{0,19}$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
WORD_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$")
CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
STOP_STAGES = ("spec-review",)          # a stop may only name this stage; anything else becomes the working stage


def clean_text(value, limit):
    """A string without control characters, cut to `limit`; anything else becomes ''."""
    return CONTROL_RE.sub("", value).strip()[:limit] if isinstance(value, str) else ""


def pick(value, regex, limit=None):
    """`value` when it is a string matching `regex` (and short enough), else ''."""
    if isinstance(value, str) and (limit is None or len(value) <= limit) and regex.match(value):
        return value
    return ""


def read_json(path, limit):
    """Return (data, problem). Refuses a missing file, a symlink, a big file and anything that is not a JSON object."""
    path = Path(path)
    try:
        if path.is_symlink() or not path.is_file():
            return None, f"{path.name} is missing"
        if path.stat().st_size > limit:
            return None, f"{path.name} is larger than {limit} bytes"
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return None, f"{path.name} cannot be read: {exc}"
    return (data, "") if isinstance(data, dict) else (None, f"{path.name} is not a JSON object")


def _absent(result):
    """True when a bugfix result says the bug is not in this repo (outputs.not_in_repo)."""
    outputs = result.get("outputs") if isinstance(result.get("outputs"), dict) else {}
    return outputs.get("not_in_repo") is True


def inspect_leg(leg_dir, out_dir, index, working_stage, allow_absent=False):
    """Validate the artifact in `leg_dir`; write the clean result.json into `out_dir`. Return the step outputs.

    state: missing (no usable artifact: the agent job crashed), stopped (the leg ended before the agent ran),
    crashed (the agent job left no result), done (a valid result; `apply` says whether there is a patch to take).
    allow_absent (fix legs): a success whose outputs.not_in_repo is true has no patch to take and sets absent=true.
    """
    out = {"state": "missing", "problem": "", "apply": "false", "status": "", "summary": "", "result_path": "", "absent": "false",
           "stop_message": "", "stop_stage": working_stage, "stop_labels": "", "parent_sha": "", "title": "",
           "type": "", "slug": "", "spec_dir": "", "bundle_name": "", "bundle_version": "", "bundle_runtime": "",
           "bundle_model": "", "bundle_hash": "", "bundle_prompt_sha256": "", "bundle_engine": ""}
    leg_dir = Path(leg_dir)
    leg, problem = read_json(leg_dir / "leg.json", MAX_LEG_BYTES)
    if leg is None:
        out["problem"] = problem
        return out
    if leg.get("version") != 1 or leg.get("index") != index or isinstance(leg.get("index"), bool):
        out["problem"] = "leg.json is not for this leg"
        return out

    if leg.get("prepared") is not True:
        out["state"] = "crashed"
        out["problem"] = "the agent job stopped before it prepared the run"
        return out

    if leg.get("proceed") is not True:
        stop = leg.get("stop") if isinstance(leg.get("stop"), dict) else {}
        out["state"] = "stopped"
        out["stop_message"] = clean_text(stop.get("message"), 4000)
        if stop.get("stage") in STOP_STAGES:
            out["stop_stage"] = stop["stage"]
        out["stop_labels"] = "stage:needs-human" if stop.get("needs_human") is True else ""
        return out

    out["parent_sha"] = pick(leg.get("parent_sha"), SHA_RE)
    out["title"] = clean_text(leg.get("title"), 300)
    out["type"] = pick(leg.get("type"), TYPE_RE)
    out["slug"] = pick(leg.get("slug"), SLUG_RE, 50)
    out["spec_dir"] = pick(leg.get("spec_dir"), SPEC_DIR_RE)
    info = leg.get("bundle") if isinstance(leg.get("bundle"), dict) else {}
    for key in ("name", "version", "runtime", "model"):
        out[f"bundle_{key}"] = pick(info.get(key), WORD_RE)
    # What the receipt records about the code that ran (CONTRACTS section 14); like the name, the agent job wrote it.
    out["bundle_hash"] = pick(info.get("hash"), SHA256_RE)
    out["bundle_prompt_sha256"] = pick(info.get("prompt_sha256"), SHA256_RE)
    out["bundle_engine"] = pick(info.get("engine"), WORD_RE)

    result, problem = read_json(leg_dir / "result.json", MAX_RESULT_BYTES)
    if result is None or not out["parent_sha"]:
        out["state"] = "crashed"
        out["problem"] = problem or "leg.json has no valid parent_sha"
        return out
    out["state"] = "done"
    out_path = Path(out_dir) / "result.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(result), encoding="utf-8")
    _, problems = runner.validate_result(out_path)
    if problems:
        result = runner.needs_human(result if isinstance(result.get("status"), str) else None, "; ".join(problems))
        result = {"status": "needs_human", "summary": str(result.get("summary", ""))[:2000]}
    elif result["status"] == "success" and not (leg_dir / "changes.patch").is_file() and not (allow_absent and _absent(result)):
        result = runner.needs_human(result, "the agent job left no patch")
    out_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    out["result_path"] = str(out_path)
    out["status"] = result["status"]
    out["summary"] = str(result.get("summary", ""))[:2000]
    out["apply"] = "true" if result["status"] == "success" else "false"
    if allow_absent and result["status"] == "success" and _absent(result):
        out["apply"], out["absent"] = "false", "true"
    return out


def _git(workspace, *args, check=True):
    proc = subprocess.run(["git", "-C", str(workspace), *args], capture_output=True, text=True)
    if check and proc.returncode != 0:
        raise runner.FactoryError(f"git {args[0]} failed: {proc.stderr.strip()[:400]}")
    return proc


SPEC_FILE_RE = re.compile(r"^specs/(?:.+/)?(spec\.md|slices\.json)$")
STATUS_VALUES = ("todo", "done")


def _blob(workspace, ref):
    proc = _git(workspace, "show", ref, check=False)
    return proc.stdout if proc.returncode == 0 else None


def spec_problems(workspace):
    """Problems with the spec files in the staged change (build and fix legs): spec.md must not change at all, and a
    specs/**/slices.json may change only its `status` values (todo or done). The same slices, in the same order."""
    names = _git(workspace, "diff", "--cached", "--name-only", "--no-renames", "-z", "HEAD").stdout.split("\0")
    problems = []
    for name in sorted(n for n in names if SPEC_FILE_RE.match(n)):
        if name.endswith("spec.md"):
            problems.append(f"{name} must not change in a build or a fix")
            continue
        old, new = _blob(workspace, f"HEAD:{name}"), _blob(workspace, f":{name}")
        try:
            old_list, new_list = json.loads(old), json.loads(new)
        except (TypeError, ValueError):
            problems.append(f"{name} was added, deleted or is not valid JSON; only its status values may change")
            continue
        same = (isinstance(old_list, list) and isinstance(new_list, list) and len(old_list) == len(new_list)
                and all(isinstance(a, dict) and isinstance(b, dict)
                        and {k: v for k, v in a.items() if k != "status"} == {k: v for k, v in b.items() if k != "status"}
                        and b.get("status", "todo") in STATUS_VALUES for a, b in zip(old_list, new_list)))
        if not same:
            problems.append(f"{name} changed more than the slices' status (todo or done)")
    return problems


def apply_leg(workspace, patch_path, parent_sha, bundle_ref, overrides_path, engine_path, config):
    """Apply the patch on a clean checkout and enforce the limits. Return a list of problems (empty means all is well).

    `workspace` is a fresh checkout of the repo (its HEAD is the tip of the base branch, or of the pull request branch for
    a revise). On success the workspace holds parent_sha plus the patch, staged and uncommitted, ready for publish.js.
    """
    try:
        if not SHA_RE.match(parent_sha or ""):
            raise runner.FactoryError("PARENT_SHA is not a 40-character sha")
        patch = Path(patch_path)
        if patch.is_symlink() or not patch.is_file():
            raise runner.FactoryError("the agent job left no patch")
        if patch.stat().st_size == 0:
            raise runner.FactoryError("the bundle produced no changes")
        if patch.stat().st_size > MAX_PATCH_BYTES:
            raise runner.FactoryError(f"the patch is larger than {MAX_PATCH_BYTES // (1024 * 1024)} MB")
        # The parent must be a commit that is already part of the branch the work continues from.
        if _git(workspace, "cat-file", "-e", f"{parent_sha}^{{commit}}", check=False).returncode != 0:
            raise runner.FactoryError("PARENT_SHA is not a commit of this repo")
        if _git(workspace, "merge-base", "--is-ancestor", parent_sha, "HEAD", check=False).returncode != 0:
            raise runner.FactoryError("PARENT_SHA is not part of the branch history")
        _git(workspace, "checkout", "--detach", "--force", "-q", parent_sha)
        _git(workspace, "clean", "-fdxq")
        applied = _git(workspace, "-c", "core.hooksPath=/dev/null", "apply", "--index", "--binary", "--whitespace=nowarn",
                       str(patch), check=False)
        if applied.returncode != 0:
            raise runner.FactoryError(f"the patch does not apply to {parent_sha[:12]}: {applied.stderr.strip()[:300]}")
        bundle_dir = runner.resolve_bundle(bundle_ref, overrides_path, engine_path)
        manifest = runner.load_manifest(bundle_dir)
        permissions = runner.with_policy_denies(manifest.get("permissions") or {}, {"config": config})
        problems = runner.enforce_permissions(permissions, workspace)
        if manifest.get("stage") in ("build", "fix"):
            problems += spec_problems(workspace)
        return problems
    except runner.FactoryError as exc:
        return [str(exc)]


def _emit(outputs, env):
    for key, value in outputs.items():
        print(f"{key}={str(value)[:200]!r}")
    path = env.get("GITHUB_OUTPUT")
    if path:
        runner._write_outputs(path, {k: str(v) for k, v in outputs.items()})


def cmd_inspect(env):
    out = inspect_leg(env["LEG_DIR"], env["OUT_DIR"], int(env["INDEX"]), env.get("WORKING_STAGE", "building"),
                       env.get("ALLOW_ABSENT") == "true")
    _emit(out, env)
    return 0


def cmd_apply(env):
    try:
        config = json.loads(env.get("CONFIG_JSON") or "{}")
    except ValueError:
        config = {}
    result_path = Path(env["RESULT_PATH"])
    problems = apply_leg(env["WORKSPACE"], Path(env["LEG_DIR"]) / "changes.patch", env.get("PARENT_SHA", ""),
                         env.get("BUNDLE", ""), env.get("OVERRIDES_PATH", ""), env.get("ENGINE_PATH") or str(runner.ENGINE_DEFAULT),
                         config)
    result = json.loads(result_path.read_text(encoding="utf-8"))
    if problems:
        result = runner.needs_human(result, "; ".join(problems))
        result_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    _emit({"status": result["status"], "summary": str(result.get("summary", ""))[:2000], "result_path": str(result_path)}, env)
    return 0


def main(argv):
    commands = {"inspect": cmd_inspect, "apply": cmd_apply}
    if len(argv) != 2 or argv[1] not in commands:
        print("usage: verify_leg.py inspect|apply", file=sys.stderr)
        return 2
    return commands[argv[1]](os.environ)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
