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


WORKFLOW_DIR = ".github/workflows/"


def changed_paths(workspace):
    """Paths changed against HEAD (untracked included, renames count both names), or None when the workspace is not a git checkout.
    In CI mode HEAD is the converter commit, so this is exactly what the agent changed."""
    ws = Path(workspace)
    if not (ws / ".git").exists():
        return None
    proc = subprocess.run(["git", "-C", str(ws), "status", "--porcelain", "-z", "-uall"], capture_output=True, text=True)
    if proc.returncode != 0:
        return None
    fields, paths, i = proc.stdout.split("\0"), [], 0
    while i < len(fields):
        entry = fields[i]
        i += 1
        if len(entry) < 4:
            continue
        paths.append(entry[3:])
        if entry[0] in "RC" and i < len(fields):
            paths.append(fields[i])
            i += 1
    return sorted(set(paths))


def workflow_files(workspace, report):
    """The generated workflow files plus every other workflow file the diff touches (an extra file the agent adds is checked too)."""
    rels = list(report.get("generated", []))
    for rel in changed_paths(workspace) or []:
        if rel.startswith(WORKFLOW_DIR) and rel.endswith((".yml", ".yaml")) and rel not in rels and (Path(workspace) / rel).is_file():
            rels.append(rel)
    return [(rel, (Path(workspace) / rel)) for rel in rels]


def converter_baseline(workspace, report, templates=None):
    """What the converter itself emits for this repo: {path: text}. The checks trust only what is identical to this."""
    from .convert import convert
    gen = report.get("generated") or []
    if not gen:
        raise MigrationError("the report lists no generated workflow")
    out_dir, _, name = gen[0].rpartition("/")
    conv = convert(workspace, templates=templates, out_dir=out_dir or ".", workflow_name=name,
                   manual_baseline_minutes=report.get("manual_baseline_minutes"))
    return dict(conv.files)


def templates_from_input(workspace, input_path=None):
    """The golden-templates file named in the bundle input's config (or TEMPLATES in the environment), as an absolute path or None."""
    raw = (os.environ.get("TEMPLATES") or "").strip()
    if not raw and input_path and Path(input_path).is_file():
        try:
            cfg = (json.loads(Path(input_path).read_text(encoding="utf-8")).get("config") or {}).get("bundles") or {}
            raw = str((cfg.get("migrate-ci") or {}).get("templates") or "").strip()
        except (ValueError, AttributeError):
            raw = ""
    if not raw:
        return None
    path = (Path(workspace) / raw).resolve()
    if raw.startswith("/") or Path(workspace).resolve() not in path.parents or not path.is_file():
        raise MigrationError(f"templates must be a file inside the target repo, got '{raw[:80]}'")
    return str(path)


def _baseline(workspace, report, templates, input_path):
    return converter_baseline(workspace, report, templates if templates is not None else templates_from_input(workspace, input_path))


def _perm_writes(perms):
    if perms == "write-all":
        return ["write-all"]
    return sorted(k for k, v in perms.items() if v == "write") if isinstance(perms, dict) else []


EXPR = re.compile(r"\$\{\{(.*?)\}\}", re.S)
# Context values an outsider can influence (issue titles, branch names, workflow inputs, earlier step outputs...).
RISKY_EXPR = re.compile(r"github\.event|github\s*\[|head_ref|ref_name|\binputs\.|\bsteps\.|\bneeds\.|toJSON\(\s*github", re.I)


def _risky_exprs(text):
    return [" ".join(m.group(0).split()) for m in EXPR.finditer(text) if RISKY_EXPR.search(m.group(1))]


def workflow_hazards(text):
    """Things a publish must not add: write permissions, pull_request_target, workflow_run, `secrets: inherit`,
    and `${{ }}` expressions with event, input, ref-name or step data inside `run:` or an `actions/github-script` script."""
    data = parse_workflow(text)
    out = set()
    triggers = data.get("on")
    names = triggers if isinstance(triggers, (list, dict)) else [triggers]
    for trigger in ("pull_request_target", "workflow_run"):
        if trigger in [str(n) for n in names]:
            out.add(f"trigger: {trigger}")
    for w in _perm_writes(data.get("permissions")):
        out.add(f"write permission at the top level: {w}")
    for jid, job in (data.get("jobs") or {}).items():
        if not isinstance(job, dict):
            continue
        for w in _perm_writes(job.get("permissions")):
            out.add(f"write permission in job '{jid}': {w}")
        if job.get("secrets") == "inherit":
            out.add(f"job '{jid}' uses `secrets: inherit`")
        for step in job.get("steps") or []:
            if not isinstance(step, dict):
                continue
            scripts = [("run script", step.get("run"))]
            if str(step.get("uses") or "").startswith("actions/github-script"):
                scripts.append(("github-script", (step.get("with") or {}).get("script") if isinstance(step.get("with"), dict) else None))
            for kind, body in scripts:
                for expr in _risky_exprs(body) if isinstance(body, str) else []:
                    out.add(f"job '{jid}': a {kind} reads untrusted context directly: {expr[:100]}")
    return out


def new_hazards(workspace, report, prefixes, templates=None, input_path=None):
    """Hazards in the workflow files now that the converter did not emit itself. Returns [(file, message)]."""
    base = _baseline(workspace, report, templates, input_path)
    allowed = set()
    for text in base.values():
        allowed |= workflow_hazards(text)
    found = []
    for rel, path in workflow_files(workspace, report):
        for h in sorted(workflow_hazards(path.read_text(encoding="utf-8")) - allowed):
            if h.startswith(prefixes):
                found.append((rel, h))
    return found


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


def check_permissions_present(workspace, templates=None, input_path=None, **_):
    report = load_report(workspace)
    lines, ok = [], True
    try:
        for rel, h in new_hazards(workspace, report, ("write permission",), templates, input_path):
            ok = False
            lines.append(f"{rel}: {h} (the converter did not emit it)")
    except (MigrationError, OSError, ValueError, yaml.YAMLError) as exc:
        return False, [f"cannot compare with the converter output: {exc}"], "FAILED"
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
    return ok, lines, "every workflow sets top-level `permissions` (read-only) and adds no write permission the converter did not emit"


def check_workflow_safety(workspace, templates=None, input_path=None, **_):
    """No pull_request_target / workflow_run, no `secrets: inherit`, no event / input / ref-name / step expressions inside `run:` or github-script unless the converter emitted them."""
    report = load_report(workspace)
    try:
        found = new_hazards(workspace, report, ("trigger", "job '"), templates, input_path)
    except (MigrationError, OSError, ValueError, yaml.YAMLError) as exc:
        return False, [f"cannot compare with the converter output: {exc}"], "FAILED"
    found = [(r, h) for r, h in found if "write permission" not in h]
    if found:
        return False, [f"{r}: {h}" for r, h in found], "workflow hazards the converter did not emit"
    return True, ["no pull_request_target, `secrets: inherit` or event data in run scripts beyond the converter's own"], \
        "no pull_request_target, `secrets: inherit` or github.event data in run scripts"


def _head_report(workspace):
    """The report as committed at HEAD (the converter's own), or None. The agent can rewrite the working-tree report."""
    proc = subprocess.run(["git", "-C", str(workspace), "show", f"HEAD:{REPORT}"], capture_output=True, text=True)
    if proc.returncode != 0:
        return None
    try:
        return json.loads(proc.stdout)
    except ValueError:
        return None


def allowed_paths(workspace, report, templates=None, input_path=None):
    """What a patch may touch: the files of a fresh converter run (not the report's `generated` list, which the agent can edit)."""
    report = _head_report(workspace) or report
    return set(_baseline(workspace, report, templates, input_path)) | {MARKDOWN, RESOLUTIONS, REPORT}


def check_changed_paths(workspace, templates=None, input_path=None, **_):
    """The patch may touch only the workflow files a fresh converter run writes, MIGRATION.md and migration-resolutions.json (plus the report)."""
    report = load_report(workspace)
    changed = changed_paths(workspace)
    if changed is None:
        return True, ["not a git checkout: changed paths not inspected"], "changed paths not inspected (no git checkout)"
    try:
        allowed = allowed_paths(workspace, report, templates, input_path)
    except (MigrationError, OSError, ValueError, yaml.YAMLError) as exc:
        return False, [f"cannot compare with the converter output: {exc}"], "FAILED"
    stray = [p for p in changed if p not in allowed]
    if stray:
        return False, ["the change touches path(s) outside the allow-list: " + ", ".join(stray[:10])], "paths outside the allow-list changed"
    return True, [f"{len(changed)} changed path(s), all in the allow-list"], f"only allow-listed paths changed ({len(changed)})"


def check_actions_pinned(workspace, templates=None, input_path=None, **_):
    report = load_report(workspace)
    lines, ok, flagged = [], True, 0
    try:
        emitted = {ln.strip() for text in _baseline(workspace, report, templates, input_path).values() for ln in text.splitlines()}
    except (MigrationError, OSError, ValueError, yaml.YAMLError) as exc:
        return False, [f"cannot compare with the converter output: {exc}"], "FAILED"
    for rel, path in workflow_files(workspace, report):
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            m = re.search(r"\buses:\s*['\"]?([^\s'\"#]+)", line)
            if not m or m.group(1).startswith("./"):
                continue
            if SHA_RE.search(m.group(1)):
                continue
            if "# pin:" in line and line.strip() in emitted:   # the flag is trusted only on a line the converter wrote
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


def check_mapped_unchanged(workspace, templates=None, input_path=None, **_):
    """Jobs the converter mapped without questions must not be rewritten (the agent may only touch open jobs). Every generated file is read."""
    report = load_report(workspace)
    lines, ok = [], True
    generated = report.get("generated") or []
    if not generated:
        return False, ["no generated workflow in the report"], "FAILED"
    now, texts = {}, {}
    for rel in generated:
        try:
            texts[rel] = (Path(workspace) / rel).read_text(encoding="utf-8")
            for jid, h in job_hashes(texts[rel]).items():
                now.setdefault(jid, (rel, h))
        except (OSError, ValueError, yaml.YAMLError) as exc:
            ok = False
            lines.append(f"{rel}: cannot be read ({exc})")
    locked = 0
    for job in report["jobs"]:
        if not job.get("emitted"):
            continue
        if job["id"] not in now:
            ok = False
            lines.append(f"job '{job['id']}' was removed from the generated workflow(s)")
        elif job["status"] == MAPPED:
            locked += 1
            if now[job["id"]][1] != job["hash"]:
                ok = False
                lines.append(f"job '{job['id']}' was fully mapped but has been changed; revert it")
    if not report.get("workflow_open"):
        base = None
        for rel, text in texts.items():
            try:
                if rel == generated[0]:
                    expected = report.get("workflow_hash")
                else:
                    base = base or _baseline(workspace, report, templates, input_path)
                    expected = workflow_hash(base[rel]) if rel in base else None
                if workflow_hash(text) != expected:
                    ok = False
                    lines.append(f"{rel}: the workflow-level settings (on, env, permissions) were changed but had no open item")
            except (MigrationError, OSError, ValueError, yaml.YAMLError) as exc:
                ok = False
                lines.append(f"{rel}: cannot compare ({exc})")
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
    "workflow_safety": check_workflow_safety,
    "changed_paths": check_changed_paths,
    "actionlint": check_actionlint,
    "mapped_unchanged": check_mapped_unchanged,
    "result_summary": check_result_summary,
}
LOCAL_CHECKS = ("yaml_valid", "report_complete", "no_inline_secrets", "env_no_shell_refs", "permissions_present", "actions_pinned", "workflow_safety", "actionlint")


def run_all(workspace, names=LOCAL_CHECKS, require_resolutions=False, templates=None):
    """Run checks outside the runner (local mode). Returns [(name, passed, lines, proof)]."""
    results = []
    for name in names:
        kwargs = {"require_resolutions": True} if name == "report_complete" and require_resolutions else {}
        kwargs["templates"] = templates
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
    elif name in ("permissions_present", "actions_pinned", "workflow_safety", "mapped_unchanged", "changed_paths"):
        kwargs = {"input_path": os.environ.get("INPUT_JSON")}
    try:
        ok, lines, proof = CHECKS[name](workspace, **kwargs)
    except (MigrationError, OSError, ValueError, yaml.YAMLError) as exc:
        ok, lines, proof = False, [f"{type(exc).__name__}: {exc}"], "FAILED"
    for line in lines:
        print(line)
    print(("PROOF: " + proof) if ok else ("PROOF: FAILED, " + (lines[0] if lines else name))[:300])
    return 0 if ok else 1
