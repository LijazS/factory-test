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
ENGINE_FOLDERS = ["actions", "bundles", "schemas", "runtime", "migrate"]   # under factory-dev/engine/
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


UNTRUSTED_JOBS = {"agent", "pentest", "test"}   # jobs that run an agent or other untrusted code (security review N1)
FETCH_JOB = "engine-fetch"


def _token_and_fetch_steps(org, major, path):
    """Steps (6-space indent) that mint a contents: read App token for the engine repo (only when the App exists) and
    check the engine out with it, falling back to the default token (enough for a public engine). ADR-039. The key is
    only ever in `with:` of the token step, never in env."""
    return [
        "      - name: Check for the App",
        "        id: engine-app",
        "        env:",
        "          HAS_APP: ${{ vars.FACTORY_IDENTITY == 'client-app' && secrets.FACTORY_APP_ID != '' }}",
        '        run: echo "has_app=$HAS_APP" >> "$GITHUB_OUTPUT"',
        "",
        "      - name: Create the engine read token",
        "        id: engine-token",
        "        if: steps.engine-app.outputs.has_app == 'true'",
        "        uses: actions/create-github-app-token@d72941d797fd3113feb6b93fd0dec494b13a2547",
        "        with:",
        "          app-id: ${{ secrets.FACTORY_APP_ID }}",
        "          private-key: ${{ secrets.FACTORY_APP_PRIVATE_KEY }}",
        f"          owner: {org}",
        "          repositories: factory-engine",
        "          permission-contents: read",
        "",
        "      - name: Fetch the engine files",
        "        uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
        "        with:",
        f"          repository: {org}/factory-engine",
        f"          ref: v{major}",
        f"          path: {path}",
        "          token: ${{ steps.engine-token.outputs.token || github.token }}",
        "          persist-credentials: false",
        "",
    ]


def _exclude_step():
    return [
        "      - name: Keep the engine files out of git",
        f"        run: if [ -d .git ]; then echo '/{ENGINE_DIR}/' >> .git/info/exclude; fi",
        "",
    ]


def _artifact_steps():
    """Steps for an untrusted job: take the engine from the engine-fetch job's artifact. No App key in this job."""
    return [
        "      - name: Download the engine files",
        "        uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093",
        "        with:",
        "          name: factory-engine-${{ github.run_attempt }}",
        "          path: ${{ runner.temp }}/engine-artifact",
        "",
        "      - name: Unpack the engine files",
        "        env:",
        f"          ENGINE_DIR: {ENGINE_DIR}",
        '        run: mkdir -p "$ENGINE_DIR" && tar -xzf "$RUNNER_TEMP/engine-artifact/engine.tgz" -C "$ENGINE_DIR"',
        "",
    ]


def _fetch_job(org, major, environment=""):
    """The job that mints the engine read token for the untrusted jobs of a workflow (ADR-039). No permissions of its
    own, skipped when the line is stopped, uploads the engine as one tarball (keeps file modes, leaves out .git).
    `environment` is the one GitHub environment the untrusted jobs use (if exactly one), so secrets kept in it (pen test) reach this job too."""
    return [
        "  # Added by package.py (ADR-039): jobs that run an agent or other untrusted code never see the App key. This job",
        "  # mints the read-only engine token, checks the engine out and hands it over as an artifact.",
        f"  {FETCH_JOB}:",
        "    if: vars.FACTORY_STOP == ''",
        "    runs-on: ubuntu-latest",
        "    timeout-minutes: 5",
        "    permissions: {}",
    ] + ([f"    environment: {environment}"] if environment else []) + [
        "    steps:",
    ] + _token_and_fetch_steps(org, major, "engine-src") + [
        "      - name: Pack the engine files",
        '        run: tar --exclude=.git -czf "$RUNNER_TEMP/engine.tgz" -C engine-src .',
        "",
        "      - name: Upload the engine files",
        "        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02",
        "        with:",
        "          name: factory-engine-${{ github.run_attempt }}",
        "          path: ${{ runner.temp }}/engine.tgz",
        "          retention-days: 1",
        "          if-no-files-found: error",
        "",
    ]


def _add_need(lines, job_start, steps_start):
    """Add FETCH_JOB to the job's `needs:` (between the job header and its steps). Returns lines inserted."""
    for i in range(job_start + 1, steps_start):
        m = re.match(r"^(    needs:)\s*(.*?)(\s+#.*)?$", lines[i])
        if not m:
            continue
        value, comment = m[2], m[3] or ""
        if value.startswith("["):
            lines[i] = f"{m[1]} [{value[1:-1].strip()}, {FETCH_JOB}]{comment}"
        elif value:
            lines[i] = f"{m[1]} [{value}, {FETCH_JOB}]{comment}"
        else:                                           # a block list: add one more item after the last
            last = i
            while last + 1 < steps_start and re.match(r"^      - ", lines[last + 1]):
                last += 1
            lines.insert(last + 1, f"      - {FETCH_JOB}")
            return 1
        return 0
    lines.insert(job_start + 1, f"    needs: [{FETCH_JOB}]")
    return 1


def add_engine_fetch(text, org, major):
    """Give every job whose steps read engine files the engine in ENGINE_DIR (ADR-039).

    Trusted jobs get the token and checkout steps directly. Jobs that run agents or untrusted code (UNTRUSTED_JOBS)
    never reference the App key: the workflow gets one `engine-fetch` job that mints the read token and uploads the
    engine, and those jobs `needs:` it and unpack the artifact."""
    lines = text.split("\n")
    jobs_at = next((i for i, ln in enumerate(lines) if re.match(r"^jobs:\s*$", ln)), None)
    if jobs_at is None:
        return text
    starts = [i for i in range(jobs_at + 1, len(lines)) if re.match(r"^  [\w-]+:\s*$", lines[i])]
    end_of_jobs = next((i for i in range(jobs_at + 1, len(lines)) if re.match(r"^\S", lines[i])), len(lines))
    jobs = []                                           # (name, start, end, steps line, first step needing the engine)
    for n, start in enumerate(starts):
        end = starts[n + 1] if n + 1 < len(starts) else end_of_jobs
        steps_at = next((i for i in range(start, end) if re.match(r"^    steps:\s*$", lines[i])), None)
        if steps_at is None:
            continue
        blocks = [i for i in range(steps_at + 1, end) if lines[i].startswith("      - ")]
        first = None
        for k, a in enumerate(blocks):
            z = blocks[k + 1] if k + 1 < len(blocks) else end
            if NEEDS_ENGINE.search("\n".join(lines[a:z])):
                first = a
                break
        if first is not None:
            jobs.append((re.match(r"^  ([\w-]+):", lines[start])[1], start, end, steps_at, first))

    need_fetch_job = False
    environments = set()
    for name, start, end, steps_at, at in sorted(jobs, key=lambda j: j[1], reverse=True):
        while at > 0 and re.match(r"^      #", lines[at - 1]):    # keep a step's own comment lines with it
            at -= 1
        if name in UNTRUSTED_JOBS:
            need_fetch_job = True
            environments.update(m[1] for m in (re.match(r"^    environment:\s*([\w-]+)\s*(?:#.*)?$", ln) for ln in lines[start:steps_at]) if m)
            lines[at:at] = (["      # Added by package.py: the engine comes from the engine-fetch job; this job never holds the App key (ADR-039)."]
                            + _artifact_steps() + _exclude_step())
            _add_need(lines, start, steps_at)
        else:
            lines[at:at] = (["      # Added by package.py: this job runs scripts and reads files that live in the engine repo (ADR-039)."]
                            + _token_and_fetch_steps(org, major, ENGINE_DIR) + _exclude_step())
    if need_fetch_job:
        lines[jobs_at + 1:jobs_at + 1] = _fetch_job(org, major, sorted(environments)[0] if len(environments) == 1 else "")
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
