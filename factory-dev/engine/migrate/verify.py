"""Deterministic checks on a migration: used by the bundle's checks/*.py and by runtime/local.py.

Each check takes the workspace folder and returns (passed, lines, proof). `migration-report.json` in the workspace root is
the baseline the converter wrote; `migration-resolutions.json` is what the agent adds.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import yaml

from .expr import SECRET_NAME, SECRET_VALUE
from .loader import MigrationError, load_pipeline
from .report import MAPPED, Report, merge_resolutions, open_items

REPORT = "migration-report.json"
RESOLUTIONS = "migration-resolutions.json"
MARKDOWN = "MIGRATION.md"
SHA_RE = re.compile(r"@[0-9a-f]{40}$")


# ---- parsing and hashing ----------------------------------------------------------------

def parse_workflow(text):
    data = yaml.safe_load(text)
    if not isinstance(data, dict):
        raise ValueError("the workflow is not a YAML mapping")
    if True in data and "on" not in data:   # YAML 1.1 reads `on:` as true
        data["on"] = data.pop(True)
    return data


def _digest(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, default=str).encode()).hexdigest()[:16]


def job_hashes(text):
    return {k: _digest(v) for k, v in (parse_workflow(text).get("jobs") or {}).items()}


def workflow_hash(text):
    data = parse_workflow(text)
    data.pop("jobs", None)
    return _digest(data)


def load_report(workspace):
    path = Path(workspace) / REPORT
    if not path.is_file():
        raise MigrationError(f"{REPORT} not found in the workspace")
    return json.loads(path.read_text(encoding="utf-8"))


def load_resolutions(workspace):
    path = Path(workspace) / RESOLUTIONS
    if not path.is_file():
        return None
    data = json.loads(path.read_text(encoding="utf-8"))
    return data.get("resolutions") if isinstance(data, dict) else data


def workflow_files(workspace, report):
    return [(rel, (Path(workspace) / rel)) for rel in report.get("generated", [])]


# ---- checks ---------------------------------------------------------------------------------

def check_yaml_valid(workspace, **_):
    report = load_report(workspace)
    lines, ok, jobs = [], True, 0
    for rel, path in workflow_files(workspace, report):
        try:
            data = parse_workflow(path.read_text(encoding="utf-8"))
            n = len(data.get("jobs") or {})
            if not n or "on" not in data:
                raise ValueError("needs `on` and at least one job")
            jobs += n
            lines.append(f"{rel}: parses, {n} job(s)")
        except (OSError, ValueError, yaml.YAMLError) as exc:
            ok = False
            lines.append(f"{rel}: FAILED {exc}")
    if not report.get("generated"):
        ok = False
        lines.append("the report lists no generated workflow")
    return ok, lines, f"{jobs} job(s) in {len(report.get('generated', []))} workflow file(s) parse as YAML"


def source_job_names(workspace, report):
    """Job names found in the GitLab files, read again independently of the converter's run."""
    from .convert import RESERVED
    entry = (report.get("source", {}).get("files") or [".gitlab-ci.yml"])[0]
    data = load_pipeline(workspace, Report(), entry)
    return [str(k) for k, v in data.items() if k not in RESERVED and isinstance(v, dict)]


def check_report_complete(workspace, require_resolutions=False, **_):
    report = load_report(workspace)
    lines, ok = [], True
    try:
        names = source_job_names(workspace, report)
    except MigrationError as exc:
        return False, [f"cannot read the GitLab pipeline again: {exc}"], "FAILED"
    listed = {j["name"] for j in report["jobs"]}
    missing = [n for n in names if n not in listed]
    if missing:
        ok = False
        lines.append("source job(s) missing from the report: " + ", ".join(missing))
    ids = {i["id"] for i in report["items"]}
    resolutions = load_resolutions(workspace)
    if resolutions is None:
        if require_resolutions and open_items(report["items"]):
            ok = False
            lines.append(f"{RESOLUTIONS} is missing: every approximated or unmapped item needs an entry")
    else:
        if not isinstance(resolutions, list):
            ok = False
            lines.append(f"{RESOLUTIONS} must be a list of entries")
            resolutions = []
        seen = set()
        for r in resolutions:
            if not isinstance(r, dict) or r.get("item") not in ids or not isinstance(r.get("resolved"), bool) \
                    or not (str(r.get("resolution") or "").strip() or str(r.get("question") or "").strip()):
                ok = False
                lines.append(f"bad resolution entry: {json.dumps(r)[:120]}")
                continue
            seen.add(r["item"])
        if require_resolutions:
            todo = [i["id"] for i in report["items"] if i["status"] != MAPPED and i["question"] and i["id"] not in seen]
            if todo:
                ok = False
                lines.append("no resolution entry for: " + ", ".join(todo))
    if ok:
        from .emit import render_markdown
        (Path(workspace) / MARKDOWN).write_text(render_markdown(report, resolutions), encoding="utf-8")
        items = merge_resolutions(report, resolutions)
        lines.append(f"{len(names)} source job(s) all in the report; {MARKDOWN} re-rendered, {len(open_items(items))} item(s) still open")
    s = report["summary"]
    return ok, lines, f"{len(names)} jobs in the report: {s['mapped']} mapped, {s['approximated']} approximated, {s['unmapped']} unmapped"


def _walk(node, path=()):
    if isinstance(node, dict):
        for k, v in node.items():
            yield path + (str(k),), v
            yield from _walk(v, path + (str(k),))
    elif isinstance(node, list):
        for i, v in enumerate(node):
            yield from _walk(v, path + (str(i),))


def check_no_inline_secrets(workspace, **_):
    report = load_report(workspace)
    lines, ok = [], True
    for rel, path in workflow_files(workspace, report):
        text = path.read_text(encoding="utf-8")
        for m in SECRET_VALUE.finditer(text):
            ok = False
            lines.append(f"{rel}: looks like a credential: {m.group(0)[:12]}...")
        for where, value in _walk(parse_workflow(text)):
            key = where[-1].replace("-", "_")
            if isinstance(value, str) and value.strip() and SECRET_NAME.search(key) and "${{" not in value \
                    and value.lower() not in ("true", "false", "inherit") and where[-2:-1] != ("permissions",):
                ok = False
                lines.append(f"{rel}: {'.'.join(where)} holds a literal value; use ${{{{ secrets.NAME }}}}")
    if ok:
        lines.append("no literal credentials in the generated workflows")
    return ok, lines, "no inline secrets in the generated workflows"


def check_env_no_shell_refs(workspace, **_):
    """GitHub does not expand `$NAME` inside `env:` values; such a value would reach the job literally."""
    report = load_report(workspace)
    lines, ok = [], True
    for rel, path in workflow_files(workspace, report):
        for where, value in _walk(parse_workflow(path.read_text(encoding="utf-8"))):
            if where[-2:-1] == ("env",) and isinstance(value, str) and re.search(r"\$\{?[A-Za-z_]", re.sub(r"\$\{\{.*?\}\}", "", value)):
                ok = False
                lines.append(f"{rel}: {'.'.join(where)} holds a shell reference ({value[:60]}); GitHub does not expand it in env")
    if ok:
        lines.append("no env value holds an unexpanded $NAME")
    return ok, lines, "no generated env value holds an unexpanded $NAME"


def check_permissions_present(workspace, **_):
    report = load_report(workspace)
    lines, ok = [], True
    for rel, path in workflow_files(workspace, report):
        data = parse_workflow(path.read_text(encoding="utf-8"))
        perms = data.get("permissions")
        if not isinstance(perms, dict):
            ok = False
            lines.append(f"{rel}: no top-level `permissions:` mapping")
            continue
        wide = [k for k, v in perms.items() if v == "write"]
        if wide:
            ok = False
            lines.append(f"{rel}: top-level permissions grant write: {', '.join(wide)}")
        else:
            lines.append(f"{rel}: top-level permissions {perms}")
    return ok, lines, "every workflow sets top-level `permissions` (read-only)"


def check_actions_pinned(workspace, **_):
    report = load_report(workspace)
    lines, ok, flagged = [], True, 0
    for rel, path in workflow_files(workspace, report):
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            m = re.search(r"\buses:\s*['\"]?([^\s'\"#]+)", line)
            if not m or m.group(1).startswith("./"):
                continue
            if SHA_RE.search(m.group(1)):
                continue
            if "# pin:" in line:
                flagged += 1
                continue
            ok = False
            lines.append(f"{rel}:{n}: {m.group(1)} is neither pinned to a commit SHA nor flagged with `# pin:`")
    if ok:
        lines.append(f"all actions pinned or flagged ({flagged} flagged for pinning)")
    return ok, lines, f"all actions are pinned to a commit SHA or flagged ({flagged} flagged)"


def check_actionlint(workspace, **_):
    report = load_report(workspace)
    exe = shutil.which("actionlint")
    if not exe:
        return True, ["actionlint not available"], "actionlint not available (not run)"
    files = [str(p) for _, p in workflow_files(workspace, report)]
    proc = subprocess.run([exe, *files], cwd=str(workspace), capture_output=True, text=True, timeout=300)
    out = (proc.stdout + proc.stderr).strip().splitlines()
    if proc.returncode == 0:
        return True, ["actionlint: no findings"], "actionlint found nothing"
    return False, ["actionlint findings:"] + out[-30:], "actionlint reported findings"


def check_mapped_unchanged(workspace, **_):
    """Jobs the converter mapped without questions must not be rewritten (the agent may only touch open jobs)."""
    report = load_report(workspace)
    lines, ok = [], True
    rel = report["generated"][0] if report.get("generated") else None
    if not rel:
        return False, ["no generated workflow in the report"], "FAILED"
    current = (Path(workspace) / rel).read_text(encoding="utf-8")
    now = job_hashes(current)
    locked = 0
    for job in report["jobs"]:
        if not job.get("emitted"):
            continue
        if job["id"] not in now:
            ok = False
            lines.append(f"job '{job['id']}' was removed from {rel}")
        elif job["status"] == MAPPED:
            locked += 1
            if now[job["id"]] != job["hash"]:
                ok = False
                lines.append(f"job '{job['id']}' was fully mapped but has been changed; revert it")
    if not report.get("workflow_open") and workflow_hash(current) != report.get("workflow_hash"):
        ok = False
        lines.append("the workflow-level settings (on, env, permissions) were changed but had no open item")
    if ok:
        lines.append(f"{locked} fully mapped job(s) are unchanged")
    return ok, lines, f"{locked} fully mapped job(s) left unchanged"


def check_result_summary(workspace, result_path=None, input_path=None, **_):
    report = load_report(workspace)
    lines, ok = [], True
    result = json.loads(Path(result_path).read_text(encoding="utf-8")) if result_path and Path(result_path).is_file() else {}
    out = result.get("outputs") or {}
    s = report["summary"]
    body = str(out.get("pr_body", ""))
    for needle in (f"{s['mapped']} mapped", f"{s['approximated']} approximated", f"{s['unmapped']} unmapped", "MIGRATION.md"):
        if needle not in body:
            ok = False
            lines.append(f"outputs.pr_body does not contain '{needle}'")
    summary = out.get("mapping_summary") or {}
    if any(summary.get(k) != s[k] for k in ("mapped", "approximated", "unmapped")):
        ok = False
        lines.append("outputs.mapping_summary does not match the report counts")
    baseline = None
    if input_path and Path(input_path).is_file():
        data = json.loads(Path(input_path).read_text(encoding="utf-8"))
        baseline = data.get("manual_baseline_minutes")
        if baseline is None:
            baseline = (((data.get("config") or {}).get("bundles") or {}).get("migrate-ci") or {}).get("manual_baseline_minutes")
    if baseline is not None and out.get("manual_baseline_minutes") != baseline:
        ok = False
        lines.append(f"outputs.manual_baseline_minutes must be {baseline}")
    if ok:
        lines.append("pr_body, mapping_summary and manual_baseline_minutes are in order")
    return ok, lines, f"PR body lists {s['mapped']} mapped, {s['approximated']} approximated, {s['unmapped']} unmapped and links {MARKDOWN}"


CHECKS = {
    "yaml_valid": check_yaml_valid,
    "report_complete": check_report_complete,
    "no_inline_secrets": check_no_inline_secrets,
    "env_no_shell_refs": check_env_no_shell_refs,
    "permissions_present": check_permissions_present,
    "actions_pinned": check_actions_pinned,
    "actionlint": check_actionlint,
    "mapped_unchanged": check_mapped_unchanged,
    "result_summary": check_result_summary,
}
LOCAL_CHECKS = ("yaml_valid", "report_complete", "no_inline_secrets", "env_no_shell_refs", "permissions_present", "actions_pinned", "actionlint")


def run_all(workspace, names=LOCAL_CHECKS, require_resolutions=False):
    """Run checks outside the runner (local mode). Returns [(name, passed, lines, proof)]."""
    results = []
    for name in names:
        kwargs = {"require_resolutions": True} if name == "report_complete" and require_resolutions else {}
        try:
            ok, lines, proof = CHECKS[name](workspace, **kwargs)
        except (MigrationError, OSError, ValueError, yaml.YAMLError) as exc:
            ok, lines, proof = False, [f"{type(exc).__name__}: {exc}"], "FAILED"
        results.append((name, ok, lines, proof))
    return results


def run_cli(name):
    """Entry point for bundles/migrate-ci/checks/<name>.py (env from the runner: WORKSPACE, RESULT_PATH, INPUT_JSON)."""
    workspace = os.environ.get("WORKSPACE") or os.getcwd()
    kwargs = {"require_resolutions": True} if name == "report_complete" else {}
    if name == "result_summary":
        kwargs = {"result_path": os.environ.get("RESULT_PATH"), "input_path": os.environ.get("INPUT_JSON")}
    try:
        ok, lines, proof = CHECKS[name](workspace, **kwargs)
    except (MigrationError, OSError, ValueError, yaml.YAMLError) as exc:
        ok, lines, proof = False, [f"{type(exc).__name__}: {exc}"], "FAILED"
    for line in lines:
        print(line)
    print(("PROOF: " + proof) if ok else ("PROOF: FAILED, " + (lines[0] if lines else name))[:300])
    return 0 if ok else 1
