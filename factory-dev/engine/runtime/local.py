#!/usr/bin/env python3
"""Local mode ("Person mode"): run a factory lane in your own checkout, as yourself.

    python3 <engine>/runtime/local.py migrate-ci --repo . [--with-agent] [--templates PATH] [--out .github/workflows]

Workflow files are changed by a named person, not by a factory identity (ADR-040). This command writes files into the working
tree and prints next steps. It never commits and never pushes: review, then `git add`, `git commit` and `git push origin` yourself.

Without --with-agent it runs only the deterministic converter and its checks (no model, works offline).
With --with-agent it then runs the migrate-ci bundle through the engine's own runner and adapter (actions/bundle-runner/runner.py)
in a throw-away copy of the checkout, and copies the agent's changes back. The runner deletes `.claude/` and `.mcp.json` from the
folder it works in, so it never works in your real checkout.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE))

from migrate import MigrationError, convert, migration_input, verify, write_outputs  # noqa: E402

COPY_IGNORE = shutil.ignore_patterns(".git", "node_modules", ".claude", ".mcp.json", "__pycache__", ".venv", "venv", ".tox")
NEVER_COPY_BACK = (".git/", ".claude/", ".mcp.json")


def say(text=""):
    print(text, flush=True)


def factory_settings(repo):
    """(config, bundles.migrate-ci settings) from the repo's factory.yml, or ({}, {}) when it has none."""
    path = repo / "factory.yml"
    if not path.is_file():
        return {}, {}
    try:
        import yaml
        config = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    except Exception as exc:   # a broken factory.yml must not stop a local run
        say(f"note: could not read factory.yml ({exc}); using defaults")
        return {}, {}
    return config, ((config.get("bundles") or {}).get("migrate-ci") or {})


def run_checks(repo, label, require_resolutions=False, templates=None):
    say(f"\nChecks {label}:")
    failed = False
    for name, ok, lines, proof in verify.run_all(str(repo), require_resolutions=require_resolutions, templates=templates):
        say(f"  {'ok  ' if ok else 'FAIL'} {name}: {proof}")
        if not ok:
            failed = True
            for line in lines[:10]:
                say(f"       {line}")
    return not failed


def sandbox_copy(repo, tmp):
    """A throw-away git repo with the current files (generated workflows included), so the runner can diff the agent's changes."""
    ws = tmp / "workspace"
    shutil.copytree(repo, ws, ignore=COPY_IGNORE, symlinks=True)
    env = dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_SYSTEM=os.devnull)
    ident = ["-c", "user.name=factory-local", "-c", "user.email=factory-local@localhost"]
    for args in (["init", "-q"], ["add", "-A"], [*ident, "commit", "-q", "-m", "baseline"]):
        subprocess.run(["git", *args], cwd=ws, env=env, check=True, capture_output=True)
    return ws


def changed_files(ws):
    out = subprocess.run(["git", "status", "--porcelain", "-z", "-uall"], cwd=ws, check=True, capture_output=True, text=True).stdout
    paths, parts, i = [], out.split("\0"), 0
    while i < len(parts):
        entry = parts[i]
        i += 1
        if len(entry) > 3:
            paths.append(entry[3:])
            if entry[0] in "RC":
                i += 1
    return paths


def run_agent(repo, conv, settings, config, args):
    sys.path.insert(0, str(ENGINE / "actions" / "bundle-runner"))
    import runner
    tmp = Path(tempfile.mkdtemp(prefix="factory-migrate-"))
    ws = sandbox_copy(repo, tmp)
    input_obj = {
        "work_item": {"number": 0, "title": "Migrate GitLab CI to GitHub Actions", "body": "", "labels": [], "author": "local"},
        "config": config, "run_url": "", "repo": {"name": repo.name, "build": "", "test": "", "lint": ""},
        "migration": migration_input(conv.report),
        "manual_baseline_minutes": conv.report.get("manual_baseline_minutes"),
    }
    if args.runtime:
        input_obj["runtime"] = args.runtime
    input_path = tmp / "input.json"
    input_path.write_text(json.dumps(input_obj), encoding="utf-8")
    say("\nRunning the migrate-ci bundle (agent) in a throw-away copy of your checkout...")
    result_path, result = runner.run_bundle("core/migrate-ci@1", input_path, ENGINE, ws, args.model or "", tmp / "rt")
    say(f"Agent run: {result.get('status')} - {str(result.get('summary', '')).splitlines()[0] if result.get('summary') else ''}")
    for c in result.get("checks", []):
        say(f"  {'ok  ' if c['passed'] else 'FAIL'} {c['name']}")
    for q in result.get("questions", []) or []:
        say(f"  question: {q}")
    copied = []
    allowed = set(conv.files) | {verify.MARKDOWN, verify.RESOLUTIONS, verify.REPORT}   # a fresh converter run, not the agent's report
    for rel in changed_files(ws):
        if rel.startswith(NEVER_COPY_BACK) or not (ws / rel).is_file():
            continue
        if rel not in allowed:
            say(f"Not copied back (outside the allow-list): {rel}")
            continue
        target = repo / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ws / rel, target)
        copied.append(rel)
    say("Copied back from the agent's copy: " + (", ".join(copied) if copied else "nothing"))
    say(f"Full result and logs: {result_path}")
    return result


def migrate_ci(args):
    repo = Path(args.repo).resolve()
    if not (repo / ".gitlab-ci.yml").is_file():
        say(f"error: {repo}/.gitlab-ci.yml not found (use --repo to point at the checkout)")
        return 2
    config, settings = factory_settings(repo)
    templates = args.templates or settings.get("templates")
    if templates and not Path(templates).is_absolute() and not Path(templates).exists():
        templates = str(repo / templates)
    baseline = args.manual_baseline_minutes if args.manual_baseline_minutes is not None else settings.get("manual_baseline_minutes")
    try:
        conv = convert(repo, templates=templates, out_dir=args.out, workflow_name=args.workflow_name, manual_baseline_minutes=baseline)
        written = write_outputs(conv, repo, force=args.force)
    except MigrationError as exc:
        say(f"error: {exc}")
        return 2
    s = conv.report["summary"]
    say(f"Converted {s['jobs']} GitLab job(s): {s['mapped']} mapped, {s['approximated']} approximated, {s['unmapped']} unmapped items.")
    say("Wrote: " + ", ".join(written))
    open_items = [i for i in conv.report["items"] if i["status"] != "mapped" and i["question"]]
    say(f"{len(open_items)} open question(s) for a person (see MIGRATION.md).")
    ok = run_checks(repo, "on the converter output", templates=templates)
    if args.with_agent:
        result = run_agent(repo, conv, settings, config, args)
        ok = run_checks(repo, "after the agent", require_resolutions=True, templates=templates) and ok
        ok = ok and result.get("status") == "success"
    say("\nNext steps (nothing was committed or pushed):")
    say("  1. Read MIGRATION.md and answer the open questions; create the secrets it names.")
    say("  2. Review the workflow(s) with `git diff` / your editor; pin any action marked `# pin:` to a commit SHA.")
    say("  3. git add .github/workflows MIGRATION.md migration-report.json")
    say("  4. git commit, then git push origin <branch>  (you do this yourself)")
    return 0 if ok else 1


def main(argv=None):
    parser = argparse.ArgumentParser(prog="local.py", description="Run a factory lane in your own checkout (never commits or pushes).")
    sub = parser.add_subparsers(dest="lane", required=True)
    p = sub.add_parser("migrate-ci", help="GitLab CI to GitHub Actions")
    p.add_argument("--repo", default=".", help="the checkout that holds .gitlab-ci.yml (default: current folder)")
    p.add_argument("--with-agent", action="store_true", help="after the converter, let the agent resolve open items (needs a model credential)")
    p.add_argument("--templates", help="YAML file mapping job kinds to your golden reusable workflows (default: bundles.migrate-ci.templates in factory.yml)")
    p.add_argument("--out", default=".github/workflows", help="folder for the generated workflow(s)")
    p.add_argument("--workflow-name", default="ci.yml", help="file name of the generated workflow")
    p.add_argument("--force", action="store_true", help="overwrite existing, different output files")
    p.add_argument("--manual-baseline-minutes", type=int, help="how long the migration takes by hand (passed through to the receipt)")
    p.add_argument("--model", help="model name for the agent (default: the adapter's own default)")
    p.add_argument("--runtime", help=argparse.SUPPRESS)   # test hook: run the agent step with another adapter (fake)
    args = parser.parse_args(argv)
    return migrate_ci(args)


if __name__ == "__main__":
    sys.exit(main())
