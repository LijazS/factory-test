#!/usr/bin/env python3
"""Evidence export (CONTRACTS.md section 31): builds evidence-<from>-<to>.zip and manifest.json.

Reads a checkout of the factory-data branch (DATA_DIR) and, when GITHUB_TOKEN is set, the history of the pen-test
authorization file from the GitHub API. Read-only: it writes only into OUT_DIR.

Env: FROM and TO (YYYY-MM-DD, inclusive, UTC), DATA_DIR (default data), OUT_DIR (default out), GITHUB_TOKEN and
GITHUB_REPOSITORY (for the authorization history), AUTH_PATH (default security/pentest-authorization.md).

The zip holds, for the range: activity lines, receipts, releases and reports (picked by their own timestamps), the
findings and pen-test indexes as they are now, the authorization file history (each version, with its PR and
approvers) and manifest.json (every file with its sha256 and size). The zip is byte-for-byte reproducible.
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


def build_manifest(files, start, end, repository, generated_at, warnings):
    """files: {path: bytes}. The manifest lists every file but itself."""
    return {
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
