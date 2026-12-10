#!/usr/bin/env python3
"""Evidence export (CONTRACTS.md section 31): builds evidence-<from>-<to>.zip and manifest.json.

Reads a checkout of the factory-data branch (DATA_DIR) and, when GITHUB_TOKEN is set, the history of the pen-test
authorization file from the GitHub API. Read-only: it writes only into OUT_DIR.

Env: FROM and TO (YYYY-MM-DD, inclusive, UTC), DATA_DIR (default data), OUT_DIR (default out), GITHUB_TOKEN and
GITHUB_REPOSITORY (for the authorization history), AUTH_PATH (default security/pentest-authorization.md).

The zip holds, for the range: activity lines, receipts, releases and reports (picked by their own timestamps), the
findings and pen-test indexes as they are now, the authorization file history (each version, with its PR and
approvers), controls/index.json and controls/<control-id>.md (per control: the receipts and activity lines that support
it), AUDITOR.md (what is inside and how to check it) and manifest.json (every file with its sha256 and size). The zip
is byte-for-byte reproducible. `verify_pack.py` checks an exported zip offline.
"""
import hashlib
import importlib.util
import io
import json
import os
import re
import sys
import zipfile
from datetime import datetime, timedelta, timezone

AUTH_PATH = "security/pentest-authorization.md"
INDEXES = ["findings/index.json", "pentest/index.json"]
DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
ZIP_TIME = (1980, 1, 1, 0, 0, 0)


class UsageError(Exception):
    pass


# ---------------------------------------------------------------- pure

def parse_day(text, name):
    if not DAY_RE.match(text or ""):
        raise UsageError(f"{name} must look like YYYY-MM-DD, got {text!r}")
    try:
        return datetime.strptime(text, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError:
        raise UsageError(f"{name} is not a real date: {text!r}")


def day_range(start_text, end_text):
    """(start, end): start of the first day, start of the day after the last (end is exclusive)."""
    start, end = parse_day(start_text, "from"), parse_day(end_text, "to")
    if end < start:
        raise UsageError("to must not be before from")
    return start, end + timedelta(days=1)


def parse_ts(value):
    """An ISO timestamp as an aware datetime, or None."""
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def in_range(value, start, end):
    ts = parse_ts(value)
    return ts is not None and start <= ts < end


def filter_jsonl(text, start, end):
    """The lines of a JSONL text whose ts is in the range (lines that are not JSON are dropped)."""
    keep = []
    for line in text.splitlines():
        try:
            record = json.loads(line)
        except ValueError:
            continue
        if isinstance(record, dict) and in_range(record.get("ts"), start, end):
            keep.append(json.dumps(record, separators=(",", ":")))
    return ("\n".join(keep) + "\n").encode("utf-8") if keep else b""


def json_in_range(raw, key, start, end):
    try:
        record = json.loads(raw)
    except ValueError:
        return False
    return isinstance(record, dict) and in_range(record.get(key), start, end)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def activity_head(files):
    """{file, hash}: the hash of the last chained line of the newest activity file in the pack (null when there is none). Written into
    the manifest so the attested pack pins the head of the chain."""
    for path in sorted((p for p in files if re.match(r"^activity/\d{4}-\d{2}\.jsonl$", p)), reverse=True):
        last = None
        for text in files[path].decode("utf-8", "replace").splitlines():
            try:
                record = json.loads(text)
            except ValueError:
                continue
            if isinstance(record, dict) and re.match(r"^[0-9a-f]{64}$", str(record.get("hash", ""))):
                last = record["hash"]
        if last:
            return {"file": path, "hash": last}
    return {"file": None, "hash": None}


def build_manifest(files, start, end, repository, generated_at, warnings):
    """files: {path: bytes}. The manifest lists every file but itself."""
    return {
        "activity_head": activity_head(files),
        "from": start.strftime("%Y-%m-%d"),
        "to": (end - timedelta(days=1)).strftime("%Y-%m-%d"),
        "repository": repository,
        "generated_at": generated_at,
        "files": [{"path": p, "sha256": sha256(files[p]), "bytes": len(files[p])} for p in sorted(files)],
        "warnings": warnings,
    }


def build_zip(files, manifest_bytes):
    """Deterministic zip: sorted names, fixed times, manifest.json first."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in [("manifest.json", manifest_bytes)] + [(p, files[p]) for p in sorted(files)]:
            info = zipfile.ZipInfo(name, date_time=ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zf.writestr(info, data)
    return buffer.getvalue()


# ---------------------------------------------------------------- controls and the auditor's note

AUDITOR = """# Evidence pack {frm} to {to}

This zip is a record of the changes the software factory made in this period, taken from the factory-data branch of
{repository}. It was exported read-only; nothing in it was edited.

## What is inside

| Path | What it is |
|---|---|
| `manifest.json` | Every file in the pack with its sha256 and size. |
| `controls/index.json` | For each control (SOC 2, ISO/IEC 27001:2022, ITIL 4) the receipts and activity lines that support it. |
| `controls/<control-id>.md` | The same, one readable page per control. |
| `receipts/<issue>/<run>.json` | One receipt per change: pull request, commits, checks, model, bundle and prompt versions, cost, and the controls it provides evidence for. |
| `activity/<year>-<month>.jsonl` | The activity log lines in the period, one JSON object per line, hash-chained. |
| `releases/`, `reports/` | Releases and weekly reports in the period. |
| `findings/index.json`, `pentest/index.json` | Vulnerability findings and pen-test indexes as they were at export time. |
| `authorization/` | History of the pen-test authorization file, with the pull request and approvers of each version. |

This pack has {receipts} receipt(s), {lines} activity line(s) and {controls} control(s) with evidence.

## How a control is claimed

Each receipt lists the controls it provides evidence for and, for each, the receipt fields that prove it. A control is
listed only when all of those fields have a value. The rules are in `engine/schemas/controls.json` of the factory
engine; read them there. A receipt made before this feature has no controls and is not counted for any control.
What a control entry shows is that the change record exists and is complete. Whether a person approved the change
is shown by the pull request itself (linked in the receipt), not by this pack alone.

## How to check the pack

1. Run `python3 verify_pack.py evidence-<from>-<to>.zip` (the script is in the engine, `actions/evidence/`). It needs only Python 3 and no network. It checks:
   - the sha256 and size of every file against `manifest.json`;
   - the activity log hash chain: each line's `hash` is the sha256 of its canonical JSON (keys sorted, no spaces, UTF-8) without `hash`, and `prev` is the `hash` of the line before it;
   - that every entry in `controls/index.json` points at files, lines and receipt fields that are in the pack.
2. Exit code 0 means every check passed; anything else prints the list of problems.
3. The chain proves lines were not changed or removed between the first and last line in the pack. The line before the first one is outside the pack, so the verifier reports its hash as the anchor; compare it with the factory-data branch if you need that link too.
4. The zip may come with a GitHub build attestation (a signed statement that the factory's workflow produced it). `gh attestation verify <zip> --repo <owner>/<repo>` checks it; the verifier runs this when given `--attestation` and `--repo` and `gh` is installed, and says so when it skips it.
"""


def pick(obj, path):
    for key in path.split("."):
        obj = obj.get(key) if isinstance(obj, dict) else None
    return obj


def safe_name(control_id):
    return re.sub(r"[^A-Za-z0-9._-]", "_", control_id)


def short(value, limit=120):
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return text if len(text) <= limit else text[: limit - 3] + "..."


def control_files(files):
    """The controls/ files and AUDITOR.md facts for a pack. files: {path: bytes}. Returns ({path: bytes}, counts).

    Reads each receipt's own `controls` (made by the record-activity action from schemas/controls.json) and, for each
    control, lists the receipts and the activity lines of the same issue and run link.
    """
    activity = {}  # (issue, run_url) -> [(file, line number, hash)]
    for path in sorted(files):
        if path.startswith("activity/") and path.endswith(".jsonl"):
            for number, line in enumerate(files[path].decode("utf-8", "replace").splitlines(), 1):
                try:
                    record = json.loads(line)
                except ValueError:
                    continue
                if isinstance(record, dict):
                    activity.setdefault((record.get("issue"), record.get("run_url")), []).append(
                        {"file": path, "line": number, "event": record.get("event"), "hash": record.get("hash")})
    controls = {}
    receipts = 0
    for path in sorted(files):
        if not re.match(r"^receipts/\d+/\d+\.json$", path):
            continue
        receipts += 1
        try:
            receipt = json.loads(files[path])
        except ValueError:
            continue
        for entry in (receipt.get("controls") or []) if isinstance(receipt, dict) else []:
            if not isinstance(entry, dict) or not entry.get("id"):
                continue
            item = controls.setdefault(entry["id"], {
                "id": entry["id"], "framework": entry.get("framework"), "ref": entry.get("ref"), "title": entry.get("title"),
                "why": entry.get("why"), "file": f"controls/{safe_name(entry['id'])}.md", "receipts": [], "activity": []})
            evidence = [e for e in entry.get("evidence") or [] if isinstance(e, str)]
            item["receipts"].append({"path": path, "issue": receipt.get("issue"), "pr": receipt.get("pr"), "evidence": evidence,
                                     "values": {e: pick(receipt, e) for e in evidence}})
            for line in activity.get((receipt.get("issue"), receipt.get("run_url")), []):
                if line not in item["activity"]:
                    item["activity"].append(line)
    ordered = [controls[k] for k in sorted(controls)]
    out = {"controls/index.json": (json.dumps({"version": 1, "controls": ordered}, indent=2, ensure_ascii=False) + "\n").encode("utf-8")}
    for item in ordered:
        out[item["file"]] = control_page(item).encode("utf-8")
    lines = sum(len(v.decode("utf-8", "replace").splitlines()) for p, v in files.items() if p.startswith("activity/") and p.endswith(".jsonl"))
    return out, {"receipts": receipts, "lines": lines, "controls": len(ordered)}


def control_page(item):
    rows = [f"# {item['id']}: {item['title'] or ''}", "", f"Framework: {item['framework']}. Reference: {item['ref']}.", "",
            f"Why these receipts count: {item['why']}", "", f"Receipts in the pack: {len(item['receipts'])}.", "",
            "| Receipt | Pull request | Evidence fields (value) |", "|---|---|---|"]
    for r in item["receipts"]:
        fields = "; ".join(f"`{e}` = `{short(r['values'][e], 60)}`".replace("|", "/") for e in r["evidence"])
        rows.append(f"| `{r['path']}` | {r['pr'] if r['pr'] is not None else ''} | {fields} |")
    rows += ["", "Activity log lines of the same runs:", ""]
    rows += [f"- `{a['file']}` line {a['line']} ({a['event']})" for a in item["activity"]] or ["- none in the pack"]
    return "\n".join(rows) + "\n"


def auditor_note(manifest_head, counts):
    return AUDITOR.format(frm=manifest_head["from"], to=manifest_head["to"], repository=manifest_head["repository"] or "the factory repository", **counts).encode("utf-8")


# ---------------------------------------------------------------- the factory-data checkout

def regular_files(data_dir, sub):
    """Relative paths (with /) of the regular files under data_dir/sub; symlinks are skipped."""
    root = os.path.join(data_dir, sub)
    out = []
    for folder, dirs, names in os.walk(root):
        dirs[:] = sorted(d for d in dirs if not os.path.islink(os.path.join(folder, d)))
        for name in sorted(names):
            full = os.path.join(folder, name)
            if not os.path.islink(full):
                out.append(os.path.relpath(full, data_dir).replace(os.sep, "/"))
    return out


def read_bytes(data_dir, rel):
    with open(os.path.join(data_dir, rel), "rb") as handle:
        return handle.read()


def collect_data_files(data_dir, start, end):
    """{path: bytes} for the range, from the factory-data checkout. A missing folder gives nothing."""
    files = {}
    for rel in regular_files(data_dir, "activity"):
        if rel.endswith(".jsonl"):
            kept = filter_jsonl(read_bytes(data_dir, rel).decode("utf-8", "replace"), start, end)
            if kept:
                files[rel] = kept
    for sub, key, pattern in [("receipts", "created_at", r"^receipts/\d+/\d+\.json$"),
                              ("releases", "created_at", r"^releases/[^/]+/[^/]+\.json$"),
                              ("reports", "generated_at", r"^reports/[^/]+\.json$")]:
        for rel in regular_files(data_dir, sub):
            if re.match(pattern, rel):
                raw = read_bytes(data_dir, rel)
                if json_in_range(raw, key, start, end):
                    files[rel] = raw
    for rel in INDEXES:
        full = os.path.join(data_dir, rel)
        if os.path.isfile(full) and not os.path.islink(full):
            files[rel] = read_bytes(data_dir, rel)
    return files


# ---------------------------------------------------------------- the authorization history (GitHub API)

def load_check_authorization():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "check-authorization", "check_authorization.py")
    spec = importlib.util.spec_from_file_location("check_authorization", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def iso(value):
    return value.strftime("%Y-%m-%dT%H:%M:%SZ")


def auth_history(api, path, start, end, ca):
    """The versions of the authorization file that matter for the range: every commit in it and the one in force before it.

    api has repo, get(path, params) and pages(path); ca is the check_authorization module (approvers, pick_pull).
    Returns ({zip path: bytes}, entries): entries say commit, time, PR and approvers for each version.
    """
    import base64
    import urllib.parse

    repo = api.repo
    default_branch = api.get(f"/repos/{repo}")["default_branch"]
    listing = f"/repos/{repo}/commits"
    commits = api.get(listing, {"sha": default_branch, "path": path, "since": iso(start), "until": iso(end), "per_page": 100})
    before = api.get(listing, {"sha": default_branch, "path": path, "until": iso(start - timedelta(seconds=1)), "per_page": 1})
    in_range_shas = {c["sha"] for c in commits}
    seen = set()
    files, entries = {}, []
    for commit in list(commits) + list(before):
        sha = commit["sha"]
        if sha in seen:
            continue
        seen.add(sha)
        meta = commit.get("commit") or {}
        entry = {"commit": sha, "committed_at": (meta.get("committer") or {}).get("date"),
                 "message": (meta.get("message") or "").split("\n")[0][:200],
                 "pr": None, "pr_title": None, "pr_author": None, "approvers": [], "in_range": sha in in_range_shas}
        pull = ca.pick_pull(api.get(f"/repos/{repo}/commits/{sha}/pulls"), default_branch)
        if pull:
            author = (pull.get("user") or {}).get("login") or ""
            reviews = api.pages(f"/repos/{repo}/pulls/{pull['number']}/reviews")
            entry.update(pr=pull["number"], pr_title=(pull.get("title") or "")[:200], pr_author=author,
                         approvers=ca.approvers(reviews, author, pull["head"]["sha"]))
        doc = api.get(f"/repos/{repo}/contents/{urllib.parse.quote(path)}", {"ref": sha})
        name = f"authorization/{sha}.md"
        files[name] = base64.b64decode(doc["content"])
        entry["file"] = name
        entries.append(entry)
    entries.sort(key=lambda e: e["committed_at"] or "")
    return files, entries


# ---------------------------------------------------------------- main

def run(env, now=None, api_factory=None):
    start, end = day_range(env.get("FROM", ""), env.get("TO", ""))
    data_dir = env.get("DATA_DIR") or "data"
    out_dir = env.get("OUT_DIR") or "out"
    repository = env.get("GITHUB_REPOSITORY", "")
    now = now or datetime.now(timezone.utc)
    warnings = []

    if os.path.isdir(data_dir):
        files = collect_data_files(data_dir, start, end)
    else:
        files = {}
        warnings.append("The factory-data branch does not exist yet: no activity, receipts, releases, findings or reports.")

    if env.get("GITHUB_TOKEN") and repository:
        try:
            ca = load_check_authorization()
            api = api_factory(env["GITHUB_TOKEN"], repository) if api_factory else ca.Api(env["GITHUB_TOKEN"], repository)
            history_files, entries = auth_history(api, env.get("AUTH_PATH") or AUTH_PATH, start, end, ca)
            files.update(history_files)
            if entries:
                files["authorization/history.json"] = (json.dumps(entries, indent=2) + "\n").encode("utf-8")
            else:
                warnings.append("The pen-test authorization file has no history in the range.")
        except Exception as exc:  # the rest of the evidence is still worth exporting
            warnings.append(f"The pen-test authorization history could not be read ({type(exc).__name__}).")
    else:
        warnings.append("No token: the pen-test authorization history was not read.")

    extra, counts = control_files(files)
    files.update(extra)
    files["AUDITOR.md"] = auditor_note({"from": start.strftime("%Y-%m-%d"), "to": (end - timedelta(days=1)).strftime("%Y-%m-%d"), "repository": repository}, counts)

    manifest = build_manifest(files, start, end, repository, now.strftime("%Y-%m-%dT%H:%M:%SZ"), warnings)
    manifest_bytes = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
    os.makedirs(out_dir, exist_ok=True)
    name = f"evidence-{manifest['from']}-{manifest['to']}.zip"
    with open(os.path.join(out_dir, name), "wb") as handle:
        handle.write(build_zip(files, manifest_bytes))
    with open(os.path.join(out_dir, "manifest.json"), "wb") as handle:
        handle.write(manifest_bytes)
    return name, manifest


def main():
    try:
        name, manifest = run(os.environ)
    except UsageError as exc:
        print(f"::error::{exc}")
        return 1
    print(f"Wrote {name}: {len(manifest['files'])} file(s).")
    for warning in manifest["warnings"]:
        print(f"::warning::{warning}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
