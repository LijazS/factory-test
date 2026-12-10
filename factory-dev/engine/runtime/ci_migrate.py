#!/usr/bin/env python3
"""CI mode of migrate-ci (engine-migrate.yml). Three commands; each reads its settings from the environment:

  prepare   agent job. Runs the deterministic converter in the target checkout, commits its output locally (so the agent's
            patch holds only what the agent changed and the bundle's deny_paths still protect the report), and writes the
            bundle input. Outputs: proceed, parent_sha, bundle, title, type, slug, stop_message.
  rebuild   publish job, on a clean checkout of the target. Runs the same converter with the same trusted settings and commits
            the output locally. The agent's patch is applied on top of this commit, never on a commit the agent named.
  verify    publish job, after the patch is applied. Runs every deterministic check of the bundle (migrate.verify.CHECKS) on the
            fresh runner, records their outcome as the result's checks, and moves HEAD back to the real parent so
            publish.js sees the whole change (converter output plus agent edits) as uncommitted work.

Nothing here talks to a remote or needs a token. Output goes to $GITHUB_OUTPUT. Local mode is runtime/local.py.
"""
import json
import os
import secrets
import subprocess
import sys
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE))
sys.path.insert(0, str(ENGINE / "actions" / "bundle-runner"))

from migrate import MigrationError, convert, migration_input, verify, write_outputs  # noqa: E402

DEFAULT_BUNDLE = "core/migrate-ci@1"
OUT_DIR = ".github/workflows"
TITLE = "Migrate GitLab CI to GitHub Actions"
IDENT = ["-c", "user.name=factory", "-c", "user.email=factory@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"]


def emit(env, outputs):
    """Print the step outputs and append them to $GITHUB_OUTPUT (a random delimiter keeps any value on its own lines)."""
    for key, value in outputs.items():
        print(f"{key}={str(value)[:200]!r}")
    path = env.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as fh:
            for key, value in outputs.items():
                mark = f"EOF_{secrets.token_hex(8)}"
                fh.write(f"{key}<<{mark}\n{value}\n{mark}\n")


def git(ws, *args):
    proc = subprocess.run(["git", "-C", str(ws), *IDENT, *args], env=dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_SYSTEM=os.devnull),
                          capture_output=True, text=True)
    if proc.returncode != 0:
        raise MigrationError(f"git {args[0]} failed: {proc.stderr.strip()[:300]}")
    return proc.stdout.strip()


def settings(config):
    bundles = config.get("bundles") if isinstance(config, dict) else None
    entry = bundles.get("migrate-ci") if isinstance(bundles, dict) else None
    return entry if isinstance(entry, dict) else {}


def baseline_of(env, config):
    """Minutes by hand: the workflow input first, then bundles.migrate-ci.manual_baseline_minutes. None when neither is set."""
    raw = (env.get("MANUAL_BASELINE") or "").strip()
    if raw:
        if not raw.isdigit():
            raise MigrationError(f"manual_baseline_minutes must be a whole number of minutes, got '{raw[:40]}'")
        return int(raw)
    value = settings(config).get("manual_baseline_minutes")
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def templates_of(env, config, ws):
    """Path of the golden templates file inside the target checkout (input first, then factory.yml), or None."""
    raw = (env.get("TEMPLATES") or "").strip() or str(settings(config).get("templates") or "").strip()
    if not raw:
        return None
    if raw.startswith("/") or ".." in raw.replace("\\", "/").split("/") or "\0" in raw:
        raise MigrationError(f"templates must be a path inside the target repo, got '{raw[:80]}'")
    path = (Path(ws) / raw).resolve()
    if Path(ws).resolve() not in path.parents or not path.is_file():
        raise MigrationError(f"the templates file '{raw[:80]}' is not in the target repo")
    return str(path)


def convert_and_commit(env, config, ws):
    """Run the converter and commit what it wrote. Returns (conversion, parent sha, commit sha)."""
    ws = Path(ws)
    if not (ws / ".gitlab-ci.yml").is_file():
        raise MigrationError("no .gitlab-ci.yml at the root of the target repo")
    parent = git(ws, "rev-parse", "HEAD")
    conv = convert(ws, templates=templates_of(env, config, ws), out_dir=OUT_DIR, workflow_name="ci.yml",
                   manual_baseline_minutes=baseline_of(env, config))
    written = write_outputs(conv, ws, force=False)
    git(ws, "add", "--", *written)
    git(ws, "commit", "-q", "--allow-empty", "-m", "migrate-ci: converter output")
    return conv, parent, git(ws, "rev-parse", "HEAD")


def load_config(env):
    try:
        data = json.loads(env.get("CONFIG_JSON") or "{}")
    except ValueError:
        data = {}
    return data if isinstance(data, dict) else {}


def cmd_prepare(env):
    config = load_config(env)
    try:
        conv, _, commit = convert_and_commit(env, config, env["WORKSPACE"])
    except MigrationError as exc:
        emit(env, {"proceed": "false", "stop_stage": "building", "stop_labels": "stage:needs-human",
                   "stop_message": f"The migration could not start: {exc}"})
        return 0
    raw_templates = (env.get("TEMPLATES") or "").strip()
    if raw_templates:   # the agent-side checks rebuild the converter output and need the same templates
        bundles = config.setdefault("bundles", {}) if isinstance(config.get("bundles", {}), dict) else {}
        bundles.setdefault("migrate-ci", {})
        if isinstance(bundles["migrate-ci"], dict):
            bundles["migrate-ci"]["templates"] = raw_templates
    input_obj = {
        "work_item": {"number": int(env.get("ISSUE") or 0), "title": TITLE, "body": "", "labels": [], "author": ""},
        "config": config,
        "run_url": env.get("RUN_URL", ""),
        "repo": {"name": env.get("TARGET", ""), "build": "", "test": "", "lint": ""},
        "migration": migration_input(conv.report),
        "manual_baseline_minutes": conv.report.get("manual_baseline_minutes"),
    }
    Path(env["INPUT_PATH"]).write_text(json.dumps(input_obj), encoding="utf-8")
    emit(env, {"proceed": "true", "parent_sha": commit, "bundle": str(settings(config).get("use") or DEFAULT_BUNDLE), "title": TITLE,
               "type": "ci", "slug": "migrate-ci"})
    return 0


def cmd_rebuild(env):
    try:
        _, parent, commit = convert_and_commit(env, load_config(env), env["WORKSPACE"])
    except MigrationError as exc:
        emit(env, {"ok": "false", "problem": str(exc), "parent_sha": "", "base_sha": ""})
        return 0
    emit(env, {"ok": "true", "problem": "", "parent_sha": commit, "base_sha": parent})
    return 0


def run_checks(ws, result_path, baseline, templates=None):
    """Run every check on the workspace. Returns (checks for the result, failure lines)."""
    probe = result_path.with_name("verify-input.json")
    probe.write_text(json.dumps({"manual_baseline_minutes": baseline}), encoding="utf-8")
    checks, failed = [], []
    for name, fn in verify.CHECKS.items():
        kwargs = {"require_resolutions": True} if name == "report_complete" else {}
        kwargs["templates"] = templates
        if name == "result_summary":
            kwargs = {"result_path": str(result_path), "input_path": str(probe)}
        try:
            ok, lines, proof = fn(ws, **kwargs)
        except Exception as exc:   # a check that cannot run is a failed check
            ok, lines, proof = False, [f"{type(exc).__name__}: {exc}"], "FAILED"
        print(f"{'ok  ' if ok else 'FAIL'} {name}: {proof}")
        if not ok:
            failed.append(f"{name}: {(lines[0] if lines else proof)[:200]}")
            for line in lines[:10]:
                print(f"       {line}")
        checks.append({"name": name, "passed": bool(ok), "summary": str(proof)[:300]})
    return checks, failed


def cmd_verify(env):
    import runner
    ws, result_path = env["WORKSPACE"], Path(env["RESULT_PATH"])
    result = json.loads(result_path.read_text(encoding="utf-8"))
    if env.get("REBUILD_OK") != "true":
        result = runner.needs_human(result, env.get("REBUILD_PROBLEM") or "the converter could not be run again on the target repo")
    elif env.get("APPLY_STATUS") == "success":
        config = load_config(env)
        try:
            templates = templates_of(env, config, ws)
        except MigrationError as exc:
            templates = None
            print(f"templates: {exc}")
        checks, failed = run_checks(ws, result_path, baseline_of(env, config), templates=templates)
        result["checks"] = checks
        if failed:
            result = runner.needs_human(result, "; ".join(failed))
        else:
            # publish.js reads the change as uncommitted work on top of the real parent commit.
            git(ws, "reset", "-q", "--soft", env["BASE_SHA"])
    # else: apply already turned the result into needs_human and said why
    result_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    emit(env, {"status": result["status"], "summary": str(result.get("summary", ""))[:2000], "result_path": str(result_path)})
    return 0


def main(argv):
    commands = {"prepare": cmd_prepare, "rebuild": cmd_rebuild, "verify": cmd_verify}
    if len(argv) != 2 or argv[1] not in commands:
        print("usage: ci_migrate.py prepare|rebuild|verify", file=sys.stderr)
        return 2
    return commands[argv[1]](os.environ)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
