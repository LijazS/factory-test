#!/usr/bin/env python3
"""Turn this dev repo into the two release trees (CONTRACTS.md section 34, ADR-028).

    python3 factory-dev/scripts/package.py <version> <org> <outdir> [--allow-dirty]

Writes <outdir>/factory-engine/ and <outdir>/factory-template/. Output is deterministic: files are written in
sorted order with fixed modes, and nothing records a time. Refuses a dirty git tree unless --allow-dirty.
A self-check fails the run when a `factory-dev/` path or an `acme/` reference is left in the output.

Engine files read by scripts at run time (bundles, dashboard) are not in the caller's checkout, so every job that
reads them gets a step that fetches the engine into ENGINE_DIR (see add_engine_fetch).
"""
import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
ENGINE_DIR = ".factory-engine"      # where jobs find the engine files, relative to the workspace
SKIP_DIRS = {"tests", "test", "node_modules", "__pycache__", ".git"}
SKIP_NAMES = {".DS_Store", "Thumbs.db"}
ENGINE_FOLDERS = ["actions", "bundles", "schemas", "runtime"]   # under factory-dev/engine/
DEV_ONLY_FILES = {"README.md"}      # the dashboard's README is about building it here
LEFTOVER = re.compile(r"factory-dev/|(?<![\w.-])acme/")

LOCAL_USES = re.compile(r"(?m)^(\s*(?:-\s+)?uses:\s*)\./factory-dev/engine/actions/([\w-]+)([ \t]*(?:#.*)?)$")
CALLER_VERSION = re.compile(r"(acme/factory-engine/[^\s@]+)@v1(?![\w.])")
NEEDS_ENGINE = re.compile(r"\.factory-engine|inputs\.dashboard_path")


class PackageError(Exception):
    pass


def parse_version(raw):
    """'v1.4.0' or '1.4.0' -> (1, 4, 0)."""
    m = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", raw.strip())
    if not m:
        raise PackageError(f"version must look like v1.4.0, got {raw!r}")
    return tuple(int(x) for x in m.groups())


def check_org(org):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*", org):
        raise PackageError(f"org must be a GitHub owner name, got {org!r}")


def tree_is_dirty(repo):
    out = subprocess.run(["git", "status", "--porcelain"], cwd=repo, capture_output=True, text=True, check=False)
    if out.returncode != 0:
        raise PackageError(f"git status failed: {out.stderr.strip()}")
    return bool(out.stdout.strip())


def list_files(root, skip_files=()):
    """Files under root (sorted, relative), leaving out test folders, caches, editor files and `skip_files`."""
    found = []
    for folder, dirs, names in os.walk(root):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
        for name in sorted(names):
            path = Path(folder) / name
            rel = path.relative_to(root)
            if name in SKIP_NAMES or path.suffix == ".pyc" or path.is_symlink() or rel.as_posix() in skip_files:
                continue
            found.append(rel)
    return sorted(found)


def rewrite(text, org, major, in_workflow):
    """The ADR-028 rewrites for one text file."""
    text = LOCAL_USES.sub(lambda m: f"{m[1]}{org}/factory-engine/actions/{m[2]}@v{major}{m[3]}", text)
    text = CALLER_VERSION.sub(lambda m: f"{m[1]}@v{major}", text)
    text = re.sub(r"factory-dev/engine(?![\w-])", ENGINE_DIR, text)
    prefix = ENGINE_DIR + "/" if in_workflow else ""
    text = re.sub(r"factory-dev/dashboard(?![\w-])", prefix + "dashboard", text)
    text = re.sub(r"factory-dev/github-app(?![\w-])", prefix + "github-app", text)
    text = text.replace("factory-dev/template/", "")
    return re.sub(r"(?<![\w.-])acme/", f"{org}/", text)


def add_engine_fetch(text, org, major):
    """Insert, in every job whose steps read engine files, a step that checks the engine out into ENGINE_DIR."""
    lines = text.split("\n")
    inserts = []                                    # (line index, job's first step needing the engine)
    steps_start = None
    blocks = []

    def close_job(end):
        for a, b in blocks:
            if NEEDS_ENGINE.search("\n".join(lines[a:b])):
                inserts.append(a)
                break
        blocks.clear()

    for i, line in enumerate(lines):
        if re.match(r"^    steps:\s*$", line):
            steps_start = i
            continue
        if steps_start is None:
            continue
        if re.match(r" {0,4}[^\s#]", line):         # a key at job level or shallower ends the steps list
            if blocks:
                blocks[-1] = (blocks[-1][0], i)
            close_job(i)
            steps_start = None
            continue
        if line.startswith("      - "):
            if blocks:
                blocks[-1] = (blocks[-1][0], i)
            blocks.append((i, len(lines)))
    if steps_start is not None:
        close_job(len(lines))

    step = [
        "      # Added by package.py: this job runs scripts and reads files that live in the engine repo.",
        "      - name: Fetch the engine files",
        "        uses: actions/checkout@v4",
        "        with:",
        f"          repository: {org}/factory-engine",
        f"          ref: v{major}",
        f"          path: {ENGINE_DIR}",
        "          persist-credentials: false",
        "",
        "      - name: Keep the engine files out of git",
        f"        run: if [ -d .git ]; then echo '/{ENGINE_DIR}/' >> .git/info/exclude; fi",
        "",
    ]
    for at in sorted(inserts, reverse=True):
        while at > 0 and re.match(r"^      #", lines[at - 1]):    # keep a step's own comment lines with it
            at -= 1
        lines[at:at] = step
    return "\n".join(lines)


def write_tree(files, outdir, org, major, workflow_dirs=()):
    """files: list of (source Path, relative destination Path). Text files are rewritten, others copied."""
    for src, rel in sorted(files, key=lambda f: f[1].as_posix()):
        dest = outdir / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        data = src.read_bytes()
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            text = None
        if text is not None:
            in_workflow = rel.parts[:2] == (".github", "workflows") and rel.suffix in (".yml", ".yaml")
            text = rewrite(text, org, major, in_workflow)
            if in_workflow and outdir.name == "factory-engine":
                text = add_engine_fetch(text, org, major)
            data = text.encode("utf-8")
        dest.write_bytes(data)
        dest.chmod(0o755 if src.stat().st_mode & 0o111 else 0o644)


def engine_files(repo):
    dev = repo / "factory-dev"
    files = []
    for folder in ENGINE_FOLDERS:
        base = dev / "engine" / folder
        files += [(base / r, Path(folder) / r) for r in list_files(base)]
    files.append((dev / "engine" / "labels.json", Path("labels.json")))
    for r in list_files(dev / "dashboard", skip_files=DEV_ONLY_FILES):
        files.append((dev / "dashboard" / r, Path("dashboard") / r))
    for r in list_files(dev / "github-app"):
        files.append((dev / "github-app" / r, Path("github-app") / r))
    for src in sorted((repo / ".github" / "workflows").glob("engine-*.yml")):
        files.append((src, Path(".github/workflows") / (src.name[len("engine-"):])))
    return files


def template_files(repo):
    base = repo / "factory-dev" / "template"
    return [(base / r, r) for r in list_files(base)]


def self_check(outdir):
    """Return a list of 'path:line: text' for every leftover dev path or placeholder org in the output."""
    problems = []
    for path in sorted(Path(outdir).rglob("*")):
        if path.is_dir():
            continue
        rel = path.relative_to(outdir).as_posix()
        if LEFTOVER.search(rel):
            problems.append(f"{rel}: path")
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        for n, line in enumerate(text.split("\n"), 1):
            if LEFTOVER.search(line):
                problems.append(f"{rel}:{n}: {line.strip()[:120]}")
    return problems


def package(version, org, outdir, repo=REPO, allow_dirty=False):
    parts = parse_version(version)
    check_org(org)
    if not allow_dirty and tree_is_dirty(repo):
        raise PackageError("the git tree has uncommitted changes (use --allow-dirty for a trial run)")
    outdir = Path(outdir)
    targets = [outdir / "factory-engine", outdir / "factory-template"]
    for t in targets:
        if t.exists():
            raise PackageError(f"{t} already exists; choose an empty output folder")
    major = parts[0]
    write_tree(engine_files(repo), targets[0], org, major)
    (targets[0] / "VERSION").write_text("v%d.%d.%d\n" % parts, encoding="utf-8")
    write_tree(template_files(repo), targets[1], org, major)
    problems = self_check(outdir)
    if problems:
        raise PackageError("self-check failed, leftovers in the output:\n  " + "\n  ".join(problems[:30]))
    return targets


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("version", help="for example v1.4.0")
    ap.add_argument("org", help="GitHub owner of the factory-engine and factory-template repos")
    ap.add_argument("outdir", help="folder that will hold factory-engine/ and factory-template/ (must not have them yet)")
    ap.add_argument("--allow-dirty", action="store_true", help="package even with uncommitted changes (trial runs only)")
    args = ap.parse_args(argv)
    try:
        targets = package(args.version, args.org, args.outdir, allow_dirty=args.allow_dirty)
    except PackageError as e:
        print(f"package: {e}", file=sys.stderr)
        return 1
    for t in targets:
        print(f"{t}: {sum(1 for p in t.rglob('*') if p.is_file())} files")
    return 0


if __name__ == "__main__":
    sys.exit(main())
