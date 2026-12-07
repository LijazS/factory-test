"""Hand-off between an agent job and its publish job (CONTRACTS.md section 7.1).

The agent job runs Claude Code, which can write anything the job's user can, so what it leaves behind is untrusted.
  collect  (agent job)   copies result.json and the declared output files into a clean folder that the job uploads.
  verify   (publish job) reads the downloaded folder as untrusted data, re-checks it with engine code from the default
                         branch and writes a clean copy: out/result.json (always valid, needs_human when anything is
                         wrong) and out/files/ (only when the result is a success and every check passed).

Artifact layout:  result.json  and, for the kinds that publish files, files/<path relative to where they are published>.
  spec          files/specs/<NNNN>-<slug>/...        published to the factory repo
  qa            files/<app>/<repo-name>/...          published to the holdout repo
  review        no files (a comment is posted from result.json)
  investigate   no files (a comment is posted from result.json)

Usage:
  agent_artifact.py collect --kind K --result RESULT_JSON --workspace DIR --out DIR
  agent_artifact.py verify  --kind K --artifact DIR --out DIR --bundle core/<name>@<major> [--overrides DIR]
                            [--input INPUT_JSON] [--issue N]
verify writes result_path, status, summary and files_root to $GITHUB_OUTPUT. It exits 0 whenever it could write a result.
"""
import argparse
import json
import os
import re
import shutil
import stat
import sys
import tempfile
import uuid
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ENGINE / "actions" / "bundle-runner"))

import runner  # noqa: E402  (the engine's own runner: schema validation, checks, permission globs)

KINDS = ("spec", "qa", "review", "investigate")
FILE_KINDS = ("spec", "qa")
SPEC_DIR_RE = re.compile(r"^specs/[0-9]{4}-[a-z0-9-]+$")   # the same pattern publish.js uses
NAME_RE = re.compile(r"^[A-Za-z0-9._@+=~-]+$")
BAD_SEGMENTS = {".", "..", ".git", ".claude", ".mcp.json"}
MAX_RESULT_BYTES = 1024 * 1024
MAX_FILES = 300
MAX_FILE_BYTES = 1024 * 1024
MAX_TOTAL_BYTES = 10 * 1024 * 1024
MAX_DEPTH = 8
MAX_OUTPUTS_CHARS = 50000


# ---- collect (agent job; the output is untrusted anyway) --------------------

def _copy_limited(src, dest):
    """Copy at most MAX_FILE_BYTES + 1 bytes, so an oversize file is still seen as oversize by verify."""
    with open(src, "rb") as reader, open(dest, "wb") as writer:
        writer.write(reader.read(MAX_FILE_BYTES + 1))


def copy_tree(src, dest):
    """Copy regular files only (a link is skipped, never followed). Stops one file past MAX_FILES."""
    src, dest, count = Path(src), Path(dest), 0
    if src.is_symlink() or not src.is_dir():
        return 0
    for folder, _dirs, names in os.walk(src, followlinks=False):
        for name in sorted(names):
            path = Path(folder) / name
            if path.is_symlink() or not path.is_file():
                continue
            count += 1
            if count > MAX_FILES + 1:
                return count
            target = dest / path.relative_to(src)
            target.parent.mkdir(parents=True, exist_ok=True)
            _copy_limited(path, target)
    return count


def collect(kind, result_path, workspace, out):
    out = Path(out)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    result_path = Path(result_path)
    if result_path.is_symlink() or not result_path.is_file():
        return
    _copy_limited(result_path, out / "result.json")
    if kind not in FILE_KINDS:
        return
    try:
        result = json.loads((out / "result.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    if kind == "spec":
        spec_dir = ((result.get("outputs") or {}).get("spec_dir")) if isinstance(result, dict) else None
        if isinstance(spec_dir, str) and SPEC_DIR_RE.match(spec_dir):
            copy_tree(Path(workspace) / spec_dir, out / "files" / spec_dir)
    elif kind == "qa":
        copy_tree(result_path.parent / "holdout", out / "files")


# ---- verify (publish job; the input is untrusted) ---------------------------

def read_result(path):
    """Return (result, problems); result is the parsed, schema-valid dict or None."""
    path = Path(path)
    try:
        info = path.lstat()
    except OSError:
        return None, ["the agent job left no result.json"]
    if not stat.S_ISREG(info.st_mode):
        return None, ["result.json is not a regular file"]
    if info.st_size > MAX_RESULT_BYTES:
        return None, [f"result.json is larger than {MAX_RESULT_BYTES // 1024} KB"]
    result, problems = runner.validate_result(path)
    return result, problems


def scan(root):
    """List the files under root. Return ({relative path: (absolute path, size)}, problems). Nothing but regular files and folders."""
    root, files, problems = Path(root), {}, []
    try:
        top = root.lstat()
    except OSError:
        return files, problems
    if not stat.S_ISDIR(top.st_mode):
        return files, ["files is not a folder"]
    total = 0
    for folder, dirs, names in os.walk(root, followlinks=False):
        rel_folder = Path(folder).relative_to(root)
        for name in list(dirs) + list(names):
            rel = (rel_folder / name).as_posix()
            kind = os.lstat(Path(folder) / name).st_mode
            if not NAME_RE.match(name) or name in BAD_SEGMENTS:
                problems.append(f"file name not allowed: {rel}")
            elif len(rel_folder.parts) + 1 > MAX_DEPTH:
                problems.append(f"too deep: {rel}")
            elif stat.S_ISLNK(kind) or not (stat.S_ISREG(kind) or stat.S_ISDIR(kind)):
                problems.append(f"not a regular file or folder: {rel}")
            elif stat.S_ISREG(kind):
                size = os.lstat(Path(folder) / name).st_size
                total += size
                files[rel] = (Path(folder) / name, size)
                if size > MAX_FILE_BYTES:
                    problems.append(f"{rel} is larger than 1 MB")
        dirs[:] = [d for d in dirs if not stat.S_ISLNK(os.lstat(Path(folder) / d).st_mode)]
        if len(files) > MAX_FILES:
            problems.append(f"more than {MAX_FILES} files")
            break
    if total > MAX_TOTAL_BYTES:
        problems.append("the files add up to more than 10 MB")
    return files, problems[:10]


def count_lines(path):
    data = Path(path).read_bytes()
    return data.count(b"\n") + (1 if data and not data.endswith(b"\n") else 0)


def kind_problems(kind, result, files, manifest, input_obj, issue):
    """Rules that depend on what the job publishes. Only called for a success result."""
    if kind in ("review", "investigate"):
        if files:
            return ["the result came with files, which this stage does not publish"]
        if len(json.dumps(result.get("outputs"))) > MAX_OUTPUTS_CHARS:   # it becomes a comment, and GitHub caps those
            return [f"outputs are longer than {MAX_OUTPUTS_CHARS} characters"]
        return []
    if kind == "qa":
        return [] if files else ["the qa result has no test files"]
    # spec
    spec_dir = (result.get("outputs") or {}).get("spec_dir")
    if not isinstance(spec_dir, str) or not SPEC_DIR_RE.match(spec_dir):
        return [f"outputs.spec_dir must match {SPEC_DIR_RE.pattern}, got {json.dumps(spec_dir)}"]
    if issue and not spec_dir.startswith(f"specs/{int(issue):04d}-"):
        return [f"outputs.spec_dir '{spec_dir}' does not belong to issue #{issue}"]
    if not files:
        return [f"no files under {spec_dir}"]
    problems = []
    stray = sorted(p for p in files if not p.startswith(spec_dir + "/"))
    if stray:
        problems.append("files outside the spec folder: " + ", ".join(stray[:5]))
    permissions = runner.with_policy_denies(manifest.get("permissions") or {}, input_obj)
    denied = sorted(p for p in files if runner.is_denied(p, (permissions.get("can_edit") or {}).get("deny_paths") or []))
    if denied:
        problems.append("denied path(s): " + ", ".join(denied[:5]))
    max_files = permissions.get("max_files_changed")
    if max_files is not None and len(files) > max_files:
        problems.append(f"{len(files)} files, limit is {max_files}")
    max_lines = permissions.get("max_lines_changed")
    if max_lines is not None and sum(count_lines(p) for p, _ in files.values()) > max_lines:
        problems.append(f"more than {max_lines} lines, limit is {max_lines}")
    return problems


def write_json(path, data):
    Path(path).write_text(json.dumps(data, indent=2), encoding="utf-8")


def verify(kind, artifact, out, bundle, overrides="", input_file="", issue=""):
    """Return the final result dict. Writes out/result.json and, when everything is fine, out/files/."""
    out = Path(out)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    artifact = Path(artifact)
    result_file = out / "result.json"

    result, problems = read_result(artifact / "result.json")
    files, file_problems = scan(artifact / "files")
    problems += file_problems
    try:
        bundle_dir = runner.resolve_bundle(bundle, overrides, ENGINE)
        manifest = runner.load_manifest(bundle_dir)
        input_obj = json.loads(Path(input_file).read_text(encoding="utf-8")) if input_file else {}
    except (runner.FactoryError, OSError, ValueError) as exc:
        write_json(result_file, runner.needs_human(result, f"the publish job could not load the bundle or the input: {exc}"))
        return json.loads(result_file.read_text())

    if result is not None and result.get("status") == "success" and not problems:
        problems += kind_problems(kind, result, files, manifest, input_obj, issue)

    # The checks of the agent job are not trusted: its `checks` list goes, and the bundle's checks run again here.
    if result is not None:
        result.pop("checks", None)
    if result is None or problems or result.get("status") != "success":
        write_json(result_file, runner.needs_human(result, "; ".join(problems)) if problems else result)
        return json.loads(result_file.read_text())

    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        files_root = out / "files"
        files_root.mkdir()
        for rel, (src, _size) in files.items():
            target = files_root / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, target)
        write_json(result_file, result)
        check_workspace = files_root                      # spec_lint looks for specs/<dir>/ here
        check_out = work / "out"
        check_out.mkdir()
        if kind == "qa":                                  # holdout_check looks for OUTPUT_DIR/holdout/<app>/<repo>/
            (check_out / "holdout").mkdir()
            shutil.copytree(files_root, check_out / "holdout", dirs_exist_ok=True)
            check_workspace = work / "empty"
            check_workspace.mkdir()
        checks = runner.run_checks(manifest, bundle_dir, check_workspace, check_out, result_file,
                                   Path(input_file) if input_file else _empty_input(work), ENGINE)
    result["checks"] = checks
    failed = [c["name"] for c in checks if not c["passed"]]
    if failed:
        write_json(result_file, runner.needs_human(result, "check(s) failed in the publish job: " + ", ".join(failed)))
        shutil.rmtree(out / "files", ignore_errors=True)
    else:
        write_json(result_file, result)
    return json.loads(result_file.read_text())


def _empty_input(folder):
    path = Path(folder) / "input.json"
    path.write_text("{}", encoding="utf-8")
    return path


def _write_outputs(path, outputs):
    with open(path, "a", encoding="utf-8") as handle:
        for key, value in outputs.items():
            delimiter = "EOF_" + uuid.uuid4().hex
            handle.write(f"{key}<<{delimiter}\n{value}\n{delimiter}\n")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    one = sub.add_parser("collect")
    one.add_argument("--kind", choices=KINDS, required=True)
    one.add_argument("--result", required=True)
    one.add_argument("--workspace", required=True)
    one.add_argument("--out", required=True)
    two = sub.add_parser("verify")
    two.add_argument("--kind", choices=KINDS, required=True)
    two.add_argument("--artifact", required=True)
    two.add_argument("--out", required=True)
    two.add_argument("--bundle", required=True)
    two.add_argument("--overrides", default="")
    two.add_argument("--input", default="")
    two.add_argument("--issue", default="")
    args = parser.parse_args(argv)

    if args.command == "collect":
        collect(args.kind, args.result, args.workspace, args.out)
        print(f"collected {args.kind} artifact in {args.out}")
        return 0

    try:
        result = verify(args.kind, args.artifact, args.out, args.bundle, args.overrides, args.input, args.issue)
    except Exception as exc:  # never leave the publish job without a result
        out = Path(args.out)
        shutil.rmtree(out, ignore_errors=True)
        out.mkdir(parents=True)
        result = runner.needs_human(None, f"unexpected error while verifying the agent result: {type(exc).__name__}: {exc}")
        write_json(out / "result.json", result)
    outputs = {"result_path": str(Path(args.out) / "result.json"), "status": result["status"],
               "files_root": str(Path(args.out) / "files"), "summary": str(result.get("summary", ""))[:2000]}
    if os.environ.get("GITHUB_OUTPUT"):
        _write_outputs(os.environ["GITHUB_OUTPUT"], outputs)
    print(f"verified {args.kind} artifact: {result['status']} - {result.get('summary', '')[:300]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
