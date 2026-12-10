#!/usr/bin/env python3
"""Offline check of an exported evidence pack (CONTRACTS.md section 31). Python 3 standard library only; no network.

    python3 verify_pack.py evidence-2026-12-01-2026-12-31.zip [--attestation FILE --repo OWNER/NAME]

Checks:
1. every file in manifest.json is in the zip with the listed sha256 and size, and the zip holds nothing else;
2. the activity log hash chain: each line's `hash` is the sha256 of its canonical JSON without `hash` (keys sorted,
   no spaces, UTF-8; the same as canonicalJson in record_activity.js) and its `prev` is the `hash` of the line before;
3. every control in controls/index.json points at files, activity lines and receipt fields that are in the pack, and
   every control a receipt claims is in the index.
Exit 0 when all pass; 1 with the list of problems; 2 for a usage error. An attestation is checked only with `gh`
installed (`gh attestation verify`); otherwise the verifier says it skipped it.
"""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import zipfile

GENESIS = "0" * 64
HASH_RE = re.compile(r"^[0-9a-f]{64}$")


def canonical_json(value):
    """Keys sorted by Unicode code point (sorted() on str), no spaces, UTF-8: the same string as canonicalJson in record_activity.js."""
    if isinstance(value, dict):
        return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + canonical_json(value[k]) for k in sorted(value)) + "}"
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(v) for v in value) + "]"
    if isinstance(value, float) or (isinstance(value, int) and not isinstance(value, bool) and abs(value) > 2**53 - 1):
        raise ValueError(f"non-integer or unsafe number {value!r} in an activity line")
    return json.dumps(value, ensure_ascii=False)


def chain_hash(record_without_hash):
    return hashlib.sha256(canonical_json(record_without_hash).encode("utf-8")).hexdigest()


def pick(obj, path):
    for key in path.split("."):
        obj = obj.get(key) if isinstance(obj, dict) else None
    return obj


def is_empty(value):
    if value is None:
        return True
    if isinstance(value, str):
        return not value.strip()
    if isinstance(value, (list, dict)):
        return len(value) == 0
    return False


# ---------------------------------------------------------------- checks (each returns problems; notes go in `notes`)

def check_manifest(zf, manifest, problems):
    names = set(zf.namelist())
    listed = {}
    for entry in manifest.get("files", []):
        path = entry.get("path", "")
        if path.startswith("/") or ".." in path.split("/"):
            problems.append(f"manifest: unsafe path {path!r}")
            continue
        listed[path] = entry
        if path not in names:
            problems.append(f"manifest: {path} is listed but not in the zip")
            continue
        data = zf.read(path)
        if hashlib.sha256(data).hexdigest() != entry.get("sha256"):
            problems.append(f"sha256 differs: {path}")
        if len(data) != entry.get("bytes"):
            problems.append(f"size differs: {path}")
    for extra in sorted(names - set(listed) - {"manifest.json"}):
        problems.append(f"zip: {extra} is not listed in manifest.json")
    return listed


MONTH_RE = re.compile(r"^activity/(\d{4})-(\d{2})\.jsonl$")


def month_number(path):
    m = MONTH_RE.match(path)
    return int(m.group(1)) * 12 + int(m.group(2)) if m else None


def check_chain(zf, paths, problems, notes, manifest=None):
    """Lines without `hash` come from before the chain and are counted; once a file has a hashed line, every later line needs one.
    A month's first `prev` must be the last hash of the month before when that month is in the pack; a later file may not restart at
    genesis; the manifest's `activity_head` (when present) must be the last hash in the pack."""
    last_of_file = {}
    lines_checked = 0
    for path in sorted(p for p in paths if p.startswith("activity/") and p.endswith(".jsonl")):
        prev, chained, unchained = None, False, 0
        for number, text in enumerate(zf.read(path).decode("utf-8").splitlines(), 1):
            try:
                record = json.loads(text)
            except ValueError:
                problems.append(f"{path} line {number}: not JSON")
                continue
            if not isinstance(record, dict) or "hash" not in record:
                if chained:
                    problems.append(f"{path} line {number}: no hash after the chain started")
                else:
                    unchained += 1
                continue
            body = {k: v for k, v in record.items() if k != "hash"}
            try:
                hash_ok = HASH_RE.match(str(record["hash"])) and chain_hash(body) == record["hash"]
            except ValueError as e:
                problems.append(f"{path} line {number}: {e}; the chain only allows integers")
                hash_ok = True
            if not hash_ok:
                problems.append(f"{path} line {number}: hash does not match the line")
            if prev is None:
                before = [q for q in last_of_file if month_number(q) is not None and month_number(path) is not None and month_number(q) == month_number(path) - 1]
                if before and record.get("prev") == GENESIS:
                    problems.append(f"{path} line {number}: the chain restarts at genesis in the middle of the range ({before[0]} comes before it)")
                elif before and record.get("prev") != last_of_file[before[0]]:
                    problems.append(f"{path} line {number}: prev is not the last hash of {before[0]} (the chain is broken between the months)")
                elif last_of_file and not before and record.get("prev") == GENESIS:
                    problems.append(f"{path} line {number}: the chain restarts at genesis in the middle of the range")
                elif not before and record.get("prev") != GENESIS:
                    anchors = [h for h in last_of_file.values() if h == record.get("prev")]
                    notes.append(f"{path} line {number}: chain starts after the pack, anchor prev {record.get('prev')}" + (" (continues the previous file)" if anchors else ""))
            elif record.get("prev") != prev:
                problems.append(f"{path} line {number}: prev is not the hash of the line before")
            prev, chained = record["hash"], True
            lines_checked += 1
        if prev:
            last_of_file[path] = prev
        if unchained:
            notes.append(f"{path}: {unchained} line(s) without a hash (from before the chain)")
    head = (manifest or {}).get("activity_head")
    if head is not None:
        last_path = max(last_of_file, default=None)
        expected = {"file": last_path, "hash": last_of_file.get(last_path)} if last_path else {"file": None, "hash": None}
        if not isinstance(head, dict) or head.get("hash") != expected["hash"] or head.get("file") != expected["file"]:
            problems.append(f"manifest: activity_head {json.dumps(head)[:120]} is not the last hash in the pack ({expected['hash']})")
    else:
        notes.append("manifest: no activity_head (a pack from before the head hash was pinned)")
    return lines_checked


def check_controls(zf, paths, problems):
    if "controls/index.json" not in paths:
        problems.append("controls/index.json is missing")
        return 0
    try:
        index = json.loads(zf.read("controls/index.json"))
    except ValueError:
        problems.append("controls/index.json is not JSON")
        return 0
    indexed = {}
    for control in index.get("controls", []):
        cid = control.get("id", "?")
        indexed[cid] = control
        if control.get("file") not in paths:
            problems.append(f"control {cid}: page {control.get('file')} is not in the pack")
        if not control.get("receipts"):
            problems.append(f"control {cid}: no receipts")
        for item in control.get("receipts", []):
            receipt_path = item.get("path")
            if receipt_path not in paths:
                problems.append(f"control {cid}: receipt {receipt_path} is not in the pack")
                continue
            receipt = json.loads(zf.read(receipt_path))
            claimed = {c.get("id") for c in receipt.get("controls") or [] if isinstance(c, dict)}
            if cid not in claimed:
                problems.append(f"control {cid}: {receipt_path} does not claim it")
            if not item.get("evidence"):
                problems.append(f"control {cid}: {receipt_path} lists no evidence fields")
            for field in item.get("evidence", []):
                if is_empty(pick(receipt, field)):
                    problems.append(f"control {cid}: {receipt_path} field {field} is empty")
        for line in control.get("activity", []):
            file_, number = line.get("file"), line.get("line")
            if file_ not in paths:
                problems.append(f"control {cid}: activity file {file_} is not in the pack")
            elif not isinstance(number, int) or not 1 <= number <= len(zf.read(file_).decode("utf-8").splitlines()):
                problems.append(f"control {cid}: {file_} has no line {number}")
    for path in sorted(p for p in paths if re.match(r"^receipts/\d+/\d+\.json$", p)):
        try:
            receipt = json.loads(zf.read(path))
        except ValueError:
            problems.append(f"{path}: not JSON")
            continue
        for claim in receipt.get("controls") or []:
            cid = claim.get("id") if isinstance(claim, dict) else None
            listed = [r.get("path") for r in indexed.get(cid, {}).get("receipts", [])]
            if path not in listed:
                problems.append(f"{path}: claims {cid} but controls/index.json does not list it")
    return len(indexed)


def check_attestation(zip_path, bundle, repo):
    """Returns (status, text): status is ok, failed or skipped."""
    gh = shutil.which("gh")
    if not gh:
        return "skipped", "attestation not checked: `gh` is not installed (cosign alone is not used by this script)"
    if not repo:
        return "skipped", "attestation not checked: pass --repo OWNER/NAME so the signer can be matched"
    done = subprocess.run([gh, "attestation", "verify", zip_path, "--bundle", bundle, "--repo", repo], capture_output=True, text=True)
    text = (done.stdout + done.stderr).strip().splitlines()
    return ("ok" if done.returncode == 0 else "failed"), "gh attestation verify: " + (text[-1] if text else f"exit {done.returncode}")


# ---------------------------------------------------------------- main

def verify(zip_path):
    """Returns (problems, notes, stats)."""
    problems, notes = [], []
    try:
        zf = zipfile.ZipFile(zip_path)
    except (OSError, zipfile.BadZipFile) as exc:
        return [f"cannot open {zip_path}: {exc}"], notes, {}
    with zf:
        bad = zf.testzip()
        if bad:
            problems.append(f"zip: {bad} is damaged")
        try:
            manifest = json.loads(zf.read("manifest.json"))
        except (KeyError, ValueError):
            return problems + ["manifest.json is missing or not JSON"], notes, {}
        listed = check_manifest(zf, manifest, problems)
        paths = set(listed)
        stats = {"files": len(listed), "chained_lines": check_chain(zf, paths, problems, notes, manifest), "controls": check_controls(zf, paths, problems)}
    return problems, notes, stats


def main(argv=None):
    parser = argparse.ArgumentParser(description="Verify an evidence pack offline.")
    parser.add_argument("zip")
    parser.add_argument("--attestation", help="attestation bundle file (needs `gh` and --repo)")
    parser.add_argument("--repo", help="OWNER/NAME that should have produced the attestation")
    args = parser.parse_args(argv)
    problems, notes, stats = verify(args.zip)
    for note in notes:
        print(f"NOTE  {note}")
    if args.attestation:
        status, text = check_attestation(args.zip, args.attestation, args.repo)
        print(f"{status.upper():5} {text}")
        if status == "failed":
            problems.append(text)
    if problems:
        for problem in problems:
            print(f"FAIL  {problem}")
        print(f"{len(problems)} problem(s). The pack does NOT verify.")
        return 1
    print(f"OK    {stats['files']} file(s) match the manifest; {stats['chained_lines']} activity line(s) chain correctly; {stats['controls']} control(s) point at files in the pack.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
