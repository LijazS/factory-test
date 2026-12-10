#!/usr/bin/env python3
"""Dashboard snapshot (CONTRACTS.md section 42, ADR-041): writes data/snapshot.json for the Pages site.

Read-only. Reads the GitHub API with the workflow's built-in token (contents, issues, pull requests, checks and
actions: read) and the factory-data branch. The dashboard reads only this file, so it holds only what the dashboard
shows: no tokens, no raw comment bodies, no agent logs. Text that a person typed is cut to a short length.

Env: GITHUB_TOKEN, GITHUB_REPOSITORY (owner/name), GITHUB_API_URL (default https://api.github.com),
FACTORY_STOP (the repository variable, may be empty), SNAPSHOT_MINUTES (the publish schedule, default 15),
CONFIG_PATH (factory.yml, default factory.yml), ENGINE_UPSTREAM (owner/name, optional), FACTORY_BOT_LOGIN
(default github-actions[bot]), FACTORY_IDENTITY (shown on the settings page, default github-token).

Usage: build_snapshot.py --out PATH
"""
import argparse
import base64
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone

VERSION = 1
DATA_BRANCH = "factory-data"
MAX_ITEMS = 300
MAX_DETAIL_ITEMS = 60       # open items whose status comment and pull requests are read
MAX_PRS = 60
MAX_RUNS = 60
MAX_EVENTS = 300
MAX_FINDINGS = 500
RELEASE_NOTES_MAX = 500   # the engine's release notes are public text, but the snapshot only needs a teaser
MAX_RECEIPT_ITEMS = 15
STATUS_MARKER = "<!-- factory:status -->"
META_PREFIX = "<!-- factory:meta "
META_SUFFIX = " -->"
OVERLAY_NEEDS_HUMAN = "stage:needs-human"
OVERLAY_BLOCKED = "stage:blocked"
SEVERITIES = ["critical", "high", "medium", "low"]
REPO_RE = re.compile(r"^(?!\.{1,2}/)[A-Za-z0-9_.-]+/(?!\.{1,2}$)[A-Za-z0-9_.-]+$")
SPEC_DIR_RE = re.compile(r"^specs/[A-Za-z0-9_.-]+$")
BRANCH_RE = re.compile(r"^[A-Za-z0-9._/-]{1,200}$")
APP_RE = re.compile(r"^[\w.-]{1,80}$")
FACTORY_RUN_RE = re.compile(r"^\.github/workflows/factory-[A-Za-z0-9_.-]+\.ya?ml(@|$)")
WAITING_RUN_RE = re.compile(r"^factory-(release|ops)\.ya?ml(@|$)")
FAILING = {"failure", "cancelled", "timed_out", "action_required", "startup_failure", "stale"}
PASSING = {"success", "neutral", "skipped"}


def clip(value, limit):
    text = value if isinstance(value, str) else ("" if value is None else str(value))
    return text if len(text) <= limit else text[: limit - 1] + "…"


# ---------------------------------------------------------------- API

class Api:
    """A very small GitHub REST reader. get() returns None for 404 (and for 403, which a built-in token gets for what
    it may not read), so one missing piece never stops the snapshot."""

    def __init__(self, token, base="https://api.github.com", repo=""):
        self.token = token
        self.base = base.rstrip("/")
        self.repo = repo

    def _request(self, url):
        req = urllib.request.Request(url, headers={
            "Authorization": f"Bearer {self.token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "lumen-factory-snapshot",
        })
        with urllib.request.urlopen(req, timeout=30) as res:  # noqa: S310 (https base from the runner)
            return json.loads(res.read().decode("utf-8")), res.headers.get("Link", "")

    def get(self, path):
        try:
            return self._request(self.base + path)[0]
        except urllib.error.HTTPError as e:
            if e.code in (403, 404, 409):
                return None
            raise

    def get_all(self, path, max_pages=3):
        url = self.base + path
        out = []
        for _ in range(max_pages):
            try:
                data, link = self._request(url)
            except urllib.error.HTTPError as e:
                if e.code in (403, 404, 409):
                    return out
                raise
            out.extend(data if isinstance(data, list) else [])
            nxt = re.search(r'<([^>]+)>;\s*rel="next"', link or "")
            if not nxt:
                break
            url = nxt.group(1)
        return out

    def read_file(self, repo, path, ref):
        q = "?ref=" + urllib.parse.quote(ref, safe="") if ref else ""
        data = self.get(f"/repos/{repo}/contents/{urllib.parse.quote(path, safe='/')}{q}")
        if not isinstance(data, dict) or data.get("type") != "file" or data.get("encoding") != "base64":
            return None
        return base64.b64decode(data.get("content", "")).decode("utf-8", errors="replace")

    def list_dir(self, repo, path, ref):
        q = "?ref=" + urllib.parse.quote(ref, safe="") if ref else ""
        data = self.get(f"/repos/{repo}/contents/{urllib.parse.quote(path, safe='/')}{q}")
        return data if isinstance(data, list) else []


# ---------------------------------------------------------------- pure parts

def label_names(labels):
    return [x for x in ((l if isinstance(l, str) else (l or {}).get("name")) for l in labels or []) if x]


# Items of these types are findings: their titles and status messages are published only with dashboard.show_finding_titles.
SECURITY_TYPES = ("vuln", "pentest")


def parse_labels(labels):
    out = {"type": "", "stage": "", "app": "", "tier": None, "needs_human": False, "blocked": False}
    for name in label_names(labels):
        if name == OVERLAY_NEEDS_HUMAN:
            out["needs_human"] = True
        elif name == OVERLAY_BLOCKED:
            out["blocked"] = True
        elif name.startswith("stage:"):
            out["stage"] = out["stage"] or name[6:]
        elif name.startswith("type:"):
            out["type"] = out["type"] or name[5:]
        elif name.startswith("app:"):
            out["app"] = out["app"] or name[4:]
        elif name.startswith("tier:") and out["tier"] is None:
            v = name[5:]
            out["tier"] = int(v) if v.isdigit() else v
    return out


def parse_meta(body):
    if not isinstance(body, str):
        return {}
    start = body.rfind(META_PREFIX)
    if start == -1:
        return {}
    end = body.find(META_SUFFIX, start)
    if end == -1:
        return {}
    try:
        value = json.loads(body[start + len(META_PREFIX):end])
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def status_comment(comments, bot_login):
    """The first status comment written by the factory's own login. A person can paste the marker, so people are ignored."""
    for c in comments or []:
        user = (c or {}).get("user") or {}
        if user.get("login") == bot_login and isinstance(c.get("body"), str) and STATUS_MARKER in c["body"]:
            return c
    return None


def status_message(body):
    """What the factory wrote under the status table (the question or reason), without markup. '' when nothing."""
    text = str(body or "").replace(STATUS_MARKER, "")
    start = text.rfind(META_PREFIX)
    if start != -1:
        end = text.find(META_SUFFIX, start)
        if end != -1:
            text = text[:start] + text[end + len(META_SUFFIX):]
    lines = text.strip().split("\n")
    last = -1
    for i, line in enumerate(lines):
        if line.startswith("|"):
            last = i
    return "\n".join(lines[last + 1:]).strip()


def _as_ref(value, default_repo):
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return {"repo": default_repo, "number": value} if value > 0 else None
    if isinstance(value, str):
        m = re.match(r"^(?:([^#\s]+)#|#)?(\d+)$", value.strip())
        if m and int(m.group(2)) > 0 and (not m.group(1) or REPO_RE.match(m.group(1))):
            return {"repo": m.group(1) or default_repo, "number": int(m.group(2))}
        return None
    if isinstance(value, dict):
        number, repo = value.get("number"), value.get("repo", default_repo)
        if isinstance(number, int) and not isinstance(number, bool) and number > 0 and isinstance(repo, str) and REPO_RE.match(repo):
            return {"repo": repo, "number": number}
    return None


def pr_refs(meta, default_repo):
    """meta -> [{repo, number, role}] with the spec pull request first. Invalid entries are dropped."""
    refs, seen = [], set()
    if "spec_pr" in meta:
        r = _as_ref(meta["spec_pr"], default_repo)
        if r:
            refs.append({**r, "role": "spec"})
            seen.add((r["repo"], r["number"]))
    raw = []
    for key in ("prs", "code_prs", "code_pr"):
        v = meta.get(key)
        raw += v if isinstance(v, list) else ([] if v is None else [v])
    for item in raw:
        r = _as_ref(item, default_repo)
        if r and (r["repo"], r["number"]) not in seen:
            seen.add((r["repo"], r["number"]))
            refs.append({**r, "role": "code"})
    return refs


def proof_chip(meta):
    p = meta.get("proof") if isinstance(meta.get("proof"), dict) else None
    if not p:
        return None
    a, t = p.get("checks_passed"), p.get("checks_total")
    ints = all(isinstance(x, int) and not isinstance(x, bool) for x in (a, t))
    if not ints or a < 0 or t < a:
        return None
    kind = "plain" if t == 0 else ("done" if a == t else "bad")
    return {"text": f"proof {a}/{t}", "kind": kind}


def summarize_checks(check_runs):
    if not isinstance(check_runs, list):
        return "unknown"
    if not check_runs:
        return "none"
    if any(c.get("status") == "completed" and c.get("conclusion") in FAILING for c in check_runs):
        return "failing"
    if any(c.get("status") != "completed" for c in check_runs):
        return "pending"
    return "passing" if all(c.get("conclusion") in PASSING for c in check_runs) else "failing"


def verify_state(check_runs):
    """The latest factory/verify check run -> {label, kind, title, url}."""
    runs = [c for c in check_runs or [] if isinstance(c, dict) and c.get("name") == "factory/verify"]
    runs.sort(key=lambda c: str(c.get("completed_at") or c.get("started_at") or ""), reverse=True)
    if not runs:
        return {"label": "not run", "kind": "plain", "title": "", "url": ""}
    c = runs[0]
    title = clip((c.get("output") or {}).get("title"), 200)
    url = c.get("html_url") if isinstance(c.get("html_url"), str) else ""
    if c.get("status") != "completed":
        return {"label": "running", "kind": "run", "title": title, "url": url}
    label = c.get("conclusion") or "unknown"
    kind = "done" if label == "success" else ("plain" if label in ("neutral", "skipped") else "bad")
    return {"label": label, "kind": kind, "title": title, "url": url}


def summarize_pr(repo, pr, check_runs):
    state = "open"
    if pr.get("merged") or pr.get("merged_at"):
        state = "merged"
    elif pr.get("state") == "closed":
        state = "closed"
    elif pr.get("draft"):
        state = "draft"
    head = pr.get("head") or {}
    head_repo = (head.get("repo") or {}).get("full_name") or ""
    ref = head.get("ref") if isinstance(head.get("ref"), str) and BRANCH_RE.match(head.get("ref")) else ""
    return {
        "repo": repo, "number": pr.get("number"), "title": clip(pr.get("title"), 200), "url": pr.get("html_url") or "",
        "state": state, "checks": summarize_checks(check_runs), "verify": verify_state(check_runs),
        "branch": ref, "branch_repo": head_repo if REPO_RE.match(head_repo or "") else "",
    }


def summarize_run(run):
    done = run.get("status") == "completed"
    if done:
        outcome = run.get("conclusion") or "unknown"
    else:
        outcome = "queued" if run.get("status") in ("queued", "waiting", "pending") else "running"
    if outcome == "success":
        kind = "done"
    elif outcome in ("running", "queued"):
        kind = "run"
    elif outcome in ("failure", "timed_out", "startup_failure", "action_required"):
        kind = "bad"
    else:
        kind = "plain"
    workflow = re.sub(r"\.ya?ml$", "", re.sub(r"@.*$", "", re.sub(r"^\.github/workflows/", "", str(run.get("path") or ""))))
    return {
        "id": run.get("id"), "workflow": workflow, "title": clip(run.get("display_title") or run.get("name"), 200),
        "outcome": outcome.replace("_", " "), "kind": kind, "status": run.get("status") or "",
        "branch": clip(run.get("head_branch"), 100), "event": run.get("event") or "",
        "actor": (run.get("actor") or {}).get("login") or "", "url": run.get("html_url") or "",
        "created_at": run.get("created_at"),
    }


def normalise_findings(index, show_titles=False):
    """findings/index.json (a list or a map keyed by fingerprint) -> what the Security page shows. By default only the counts of open
    findings by severity are published; the rows (titles, paths, packages) only with `dashboard.show_finding_titles: true`."""
    if not isinstance(index, dict) or not isinstance(index.get("findings"), (list, dict)):
        return None
    entries = index["findings"]
    pairs = [(f.get("fingerprint") if isinstance(f, dict) else None, f) for f in entries] if isinstance(entries, list) else list(entries.items())
    rows = []
    for key, f in pairs:
        if not isinstance(f, dict):
            continue
        line, issue = f.get("line"), f.get("issue")
        rows.append({
            "fingerprint": clip(f.get("fingerprint") or key, 80), "tool": clip(f.get("tool"), 40),
            "severity": f.get("severity") if f.get("severity") in SEVERITIES else "low",
            "title": clip(f.get("title"), 200), "repo": clip(f.get("repo"), 100), "app": clip(f.get("app"), 80),
            "path": clip(f.get("path"), 200), "line": line if isinstance(line, int) and not isinstance(line, bool) else None,
            "package": clip(f.get("package"), 100), "installed_version": clip(f.get("installed_version"), 40),
            "fixed_version": clip(f.get("fixed_version"), 40), "status": "fixed" if f.get("status") == "fixed" else "open",
            "issue": issue if isinstance(issue, int) and not isinstance(issue, bool) and issue > 0 else None,
        })
    rows.sort(key=lambda r: (SEVERITIES.index(r["severity"]), r["title"]))
    updated = index.get("updated_at") if isinstance(index.get("updated_at"), str) else None
    counts = {sev: sum(1 for r in rows if r["severity"] == sev and r["status"] == "open") for sev in SEVERITIES}
    return {"updated_at": updated, "titles_shown": bool(show_titles), "counts": counts, "findings": rows[:MAX_FINDINGS] if show_titles else []}


def normalise_release(name, r):
    if not isinstance(r, dict):
        return None
    items = [i.get("number") if isinstance(i, dict) else i for i in (r.get("items") if isinstance(r.get("items"), list) else [])]
    approved = r.get("approved_by")
    return {
        "name": clip(name, 80), "version": clip(r.get("version"), 80),
        "items": [n for n in items if isinstance(n, int) and not isinstance(n, bool) and n > 0],
        "approved_by": ", ".join(str(a) for a in approved) if isinstance(approved, list) else clip(approved, 200),
        "created_at": r.get("created_at") if isinstance(r.get("created_at"), str) else None,
        "run_url": r.get("run_url") if isinstance(r.get("run_url"), str) else "",
        "notes": clip(r.get("notes"), 4000),
    }


def front_matter(text):
    """The YAML front matter of the pen-test authorization file (between the first two --- lines). Never published as is."""
    lines = str(text or "").replace("\r\n", "\n").split("\n")
    if not lines or lines[0].strip() != "---":
        return ""
    try:
        end = lines.index("---", 1)
    except ValueError:
        return ""
    return "\n".join(lines[1:end])[:20000]


def _as_time(v):
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=timezone.utc)
    if isinstance(v, date):
        return datetime(v.year, v.month, v.day, tzinfo=timezone.utc)
    if isinstance(v, str):
        try:
            return _as_time(datetime.fromisoformat(v.replace("Z", "+00:00")))
        except ValueError:
            return None
    return None


def authorization_summary(text, now):
    """What the dashboard may know about the pen-test authorization: authorized now, window end, number of targets.
    Owner, contact, URLs and techniques are never published. A file that does not parse gives authorized=false."""
    out = {"authorized": False, "window_end": None, "targets": 0}
    try:
        import yaml  # PyYAML, installed by the workflow step
        doc = yaml.safe_load(front_matter(text))
        window = doc.get("window") if isinstance(doc, dict) else None
        targets = doc.get("targets") if isinstance(doc, dict) else None
        start, end = _as_time(window.get("start")), _as_time(window.get("end"))
        count = len(targets) if isinstance(targets, list) else 0
    except Exception:  # noqa: BLE001 (anything unreadable counts as not authorized)
        return out
    out["targets"] = count
    if end:
        out["window_end"] = end.strftime("%Y-%m-%dT%H:%M:%SZ")
    out["authorized"] = bool(start and end and count and start <= now <= end)
    return out


REPORT_METRIC_FIELDS = ("value", "numerator", "denominator", "note")


def pick_report(data):
    """Only what the dashboard shows of a weekly report: week, generated_at and per metric value, numerator, denominator, note."""
    if not isinstance(data, dict):
        return {}
    metrics = data.get("metrics")
    if isinstance(metrics, dict):
        pairs = list(metrics.items())
    elif isinstance(metrics, list):
        pairs = [(m.get("name"), m) for m in metrics if isinstance(m, dict)]
    else:
        pairs = []
    out = {k: data[k] for k in ("week", "generated_at") if isinstance(data.get(k), str)}
    out["metrics"] = {str(k)[:80]: {f: (m[f][:300] if isinstance(m[f], str) else m[f]) for f in REPORT_METRIC_FIELDS
                                     if f in m and (m[f] is None or isinstance(m[f], (str, int, float, bool)))}
                      for k, m in pairs[:50] if k and isinstance(m, dict)}
    return out


def pick_sync_prs(pulls):
    out = []
    for p in pulls or []:
        title = str(p.get("title") or "")
        ref = str((p.get("head") or {}).get("ref") or "")
        if "sync-engine" in title.lower() or "sync-engine" in ref.lower():
            out.append({"number": p.get("number"), "title": clip(title, 200), "url": p.get("html_url") or ""})
    return out[:10]


# ---------------------------------------------------------------- build

def _read_json(api, repo, path, ref):
    text = api.read_file(repo, path, ref)
    if text is None:
        return None
    try:
        return json.loads(text)
    except ValueError:
        return None


def _settings(api, repo, branch, cfg):
    path = cfg.get("config_path") or "factory.yml"
    text = api.read_file(repo, path, branch)
    # Only a parsed allow-list of what the dashboard shows. The raw file is never published (it can hold names, hosts and rules).
    out = {"path": path, "found": text is not None, "identity": cfg.get("identity") or "github-token",
           "mode": "", "engine_ref": "", "apps": [], "limits": {}, "budgets": {}, "show_finding_titles": False}
    runbooks = []
    if text:
        try:
            import yaml  # PyYAML, installed by the workflow step
            doc = yaml.safe_load(text)
        except Exception:  # noqa: BLE001 (a config that does not parse still shows as text)
            doc = None
        if isinstance(doc, dict):
            policies = doc.get("policies") if isinstance(doc.get("policies"), dict) else {}
            dash = doc.get("dashboard") if isinstance(doc.get("dashboard"), dict) else {}
            out["show_finding_titles"] = dash.get("show_finding_titles") is True
            out["mode"] = str(policies.get("mode") or "shadow")
            out["engine_ref"] = str((doc.get("engine") or {}).get("ref") or "") if isinstance(doc.get("engine"), dict) else ""
            limits = policies.get("limits") if isinstance(policies.get("limits"), dict) else {}
            out["limits"] = {k: v for k, v in limits.items() if isinstance(v, (int, float)) and not isinstance(v, bool)}
            budgets = doc.get("budgets") if isinstance(doc.get("budgets"), dict) else {}
            out["budgets"] = {k: v for k, v in budgets.items() if isinstance(v, (int, float)) and not isinstance(v, bool)}
            for app in doc.get("apps") if isinstance(doc.get("apps"), list) else []:
                if isinstance(app, dict) and APP_RE.match(str(app.get("name") or "")):
                    autonomy = app.get("autonomy") if isinstance(app.get("autonomy"), dict) else {}
                    out["apps"].append({
                        "name": str(app["name"]), "criticality": clip(app.get("criticality"), 20), "autonomy": clip(autonomy.get("mode"), 30),
                        "repos": [clip(r.get("name"), 100) for r in app.get("repos", []) if isinstance(r, dict)][:20],
                    })
            ops = doc.get("ops") if isinstance(doc.get("ops"), dict) else {}
            for rb in ops.get("runbooks") if isinstance(ops.get("runbooks"), list) else []:
                if isinstance(rb, dict) and isinstance(rb.get("name"), str) and rb["name"].strip():
                    runbooks.append({"name": clip(rb["name"].strip(), 100), "description": clip(rb.get("description"), 300)})
    return out, runbooks[:30]


def _pull_details(api, refs_by_item, default_repo):
    wanted, seen = [], set()
    for number, refs in refs_by_item:
        for r in refs:
            key = (r["repo"], r["number"])
            if key not in seen and len(wanted) < MAX_PRS:
                seen.add(key)
                wanted.append((number, r))

    def load(entry):
        item, r = entry
        pr = api.get(f"/repos/{r['repo']}/pulls/{r['number']}")
        if not isinstance(pr, dict):
            return {"repo": r["repo"], "number": r["number"], "item": item, "role": r["role"], "error": "not readable with the token this snapshot uses"}
        sha = (pr.get("head") or {}).get("sha")
        checks = api.get(f"/repos/{r['repo']}/commits/{sha}/check-runs?per_page=100") if sha else None
        runs = checks.get("check_runs") if isinstance(checks, dict) else None
        return {**summarize_pr(r["repo"], pr, runs), "item": item, "role": r["role"]}

    with ThreadPoolExecutor(max_workers=6) as pool:
        return list(pool.map(load, wanted))


def _items(api, repo, cfg, show_titles=False):
    issues = api.get_all(f"/repos/{repo}/issues?state=all&sort=updated&direction=desc&per_page=100", max_pages=3)
    items = []
    for issue in issues:
        if not isinstance(issue, dict) or issue.get("pull_request"):
            continue
        p = parse_labels(issue.get("labels"))
        if not (p["type"] or p["stage"]):
            continue
        items.append({
            "number": issue["number"], "title": clip(issue.get("title"), 200) if (show_titles or p["type"] not in SECURITY_TYPES) else "", "url": issue.get("html_url") or "",
            "state": issue.get("state") or "open", "updated_at": issue.get("updated_at"),
            "opened_by": (issue.get("user") or {}).get("login") or "",
            "type": p["type"], "stage": p["stage"], "app": p["app"], "tier": p["tier"],
            "needs_human": p["needs_human"], "blocked": p["blocked"], "labels": label_names(issue.get("labels"))[:30],
            "proof": None, "message": "", "prs": [], "spec_dir": "",
        })
        if len(items) >= MAX_ITEMS:
            break
    detail = [i for i in items if i["state"] == "open"][:MAX_DETAIL_ITEMS]

    def read(item):
        comments = api.get(f"/repos/{repo}/issues/{item['number']}/comments?per_page=100")
        c = status_comment(comments if isinstance(comments, list) else [], cfg["bot_login"])
        if not c:
            return
        meta = parse_meta(c["body"])
        item["prs"] = pr_refs(meta, repo)
        item["proof"] = proof_chip(meta)
        if isinstance(meta.get("spec_dir"), str) and SPEC_DIR_RE.match(meta["spec_dir"]):
            item["spec_dir"] = meta["spec_dir"]
        if item["needs_human"] and (show_titles or item["type"] not in SECURITY_TYPES):
            item["message"] = clip(status_message(c["body"]), 600)

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(read, detail))
    return items


def _receipts(api, repo):
    dirs = [e for e in api.list_dir(repo, "receipts", DATA_BRANCH) if e.get("type") == "dir" and re.match(r"^\d+$", str(e.get("name")))]
    dirs.sort(key=lambda e: int(e["name"]), reverse=True)
    rows = []
    for d in dirs[:MAX_RECEIPT_ITEMS]:
        files = sorted((e["name"] for e in api.list_dir(repo, f"receipts/{d['name']}", DATA_BRANCH) if e.get("type") == "file" and str(e.get("name")).endswith(".json")), reverse=True)
        for name in files[:2]:
            r = _read_json(api, repo, f"receipts/{d['name']}/{name}", DATA_BRANCH)
            if not isinstance(r, dict):
                continue
            controls = r.get("controls")
            if isinstance(controls, dict):
                controls = sorted(controls.keys())
            rows.append({
                "issue": int(d["name"]), "pr": clip(r.get("pr"), 100), "bundle": clip(r.get("bundle"), 60),
                "controls": [clip(c if isinstance(c, str) else (c or {}).get("id"), 60) for c in controls][:12] if isinstance(controls, list) else [],
                "created_at": r.get("created_at") if isinstance(r.get("created_at"), str) else None,
            })
    return {"count": len(rows), "note": f"Latest receipts of the {MAX_RECEIPT_ITEMS} newest items", "recent": rows}


def _activity(api, repo, now):
    y, m = now.year, now.month
    months = [f"{y}-{m:02d}", f"{y - 1}-12" if m == 1 else f"{y}-{m - 1:02d}"]
    events = []
    for month in months:
        text = api.read_file(repo, f"activity/{month}.jsonl", DATA_BRANCH)
        for line in (text or "").split("\n"):
            if not line.strip():
                continue
            try:
                e = json.loads(line)
            except ValueError:
                continue
            if isinstance(e, dict):
                events.append({
                    "ts": e.get("ts") if isinstance(e.get("ts"), str) else "", "issue": e.get("issue") if isinstance(e.get("issue"), int) else None,
                    "event": clip(e.get("event"), 60), "stage_from": clip(e.get("stage_from"), 40), "stage_to": clip(e.get("stage_to"), 40),
                    "actor": clip(e.get("actor"), 60), "detail": clip(e.get("detail"), 300),
                    "run_url": e.get("run_url") if isinstance(e.get("run_url"), str) and e["run_url"].startswith("https://") else "",
                })
    events.sort(key=lambda e: e["ts"], reverse=True)
    return events[:MAX_EVENTS]


def _releases(api, repo, apps):
    blocks = []
    for app in apps:
        if not APP_RE.match(app):
            continue
        names = sorted((e["name"] for e in api.list_dir(repo, f"releases/{app}", DATA_BRANCH) if e.get("type") == "file" and re.match(r"^[\w.+-]+\.json$", str(e.get("name")))), reverse=True)[:5]
        rows = []
        for name in names:
            r = normalise_release(name, _read_json(api, repo, f"releases/{app}/{name}", DATA_BRANCH))
            rows.append(r or {"name": name, "error": "could not be read"})
        blocks.append({"app": app, "releases": rows})
    return blocks


def build(api, cfg, now=None):
    """cfg: repo (owner/name), bot_login, stop, schedule_minutes, config_path, upstream, identity. Returns the snapshot dict."""
    now = now or datetime.now(timezone.utc)
    repo = cfg["repo"]
    owner, name = repo.split("/", 1)
    info = api.get(f"/repos/{repo}") or {}
    branch = info.get("default_branch") if isinstance(info.get("default_branch"), str) else "main"

    settings, runbooks = _settings(api, repo, branch, cfg)
    items = _items(api, repo, cfg, settings.get("show_finding_titles"))
    refs = [(i["number"], i["prs"]) for i in items if i["state"] == "open" and i["prs"]]
    pulls = _pull_details(api, refs, repo)
    by_key = {(p["repo"], p["number"]): p for p in pulls}
    for i in items:                                   # the spec link follows the spec pull request while it is open
        spec_pr = next((r for r in i["prs"] if r["role"] == "spec"), None)
        i["spec"] = None
        if i["spec_dir"]:
            pr = by_key.get((spec_pr["repo"], spec_pr["number"])) if spec_pr else None
            on_branch = bool(pr and pr.get("state") in ("open", "draft") and pr.get("branch") and pr.get("branch_repo"))
            ref_repo, ref = (pr["branch_repo"], pr["branch"]) if on_branch else (repo, branch)
            base = f"https://github.com/{ref_repo}"
            path = f"{i['spec_dir']}/spec.md"
            i["spec"] = {"dir": i["spec_dir"], "ref": ref, "url": f"{base}/blob/{ref}/{path}", "edit_url": f"{base}/edit/{ref}/{path}" if on_branch else ""}
        del i["spec_dir"]
    open_pulls = [p for p in pulls if p.get("state") in ("open", "draft") or "error" in p]

    runs_raw = (api.get(f"/repos/{repo}/actions/runs?per_page=100") or {}).get("workflow_runs", [])
    factory_runs = [r for r in runs_raw if isinstance(r, dict) and FACTORY_RUN_RE.match(str(r.get("path") or ""))]
    runs = [summarize_run(r) for r in factory_runs][:MAX_RUNS]
    waiting = [{k: r[k] for k in ("id", "workflow", "title", "url", "created_at")}
               for r in runs if r["status"] == "waiting" and WAITING_RUN_RE.match(r["workflow"] + ".yml")]

    setup_runs = (api.get(f"/repos/{repo}/actions/workflows/factory-setup.yml/runs?per_page=1") or {}).get("workflow_runs", [])
    setup = None
    if setup_runs:
        s = summarize_run(setup_runs[0])
        setup = {k: s[k] for k in ("id", "outcome", "kind", "event", "url", "created_at")}

    findings = normalise_findings(_read_json(api, repo, "findings/index.json", DATA_BRANCH), settings.get("show_finding_titles"))
    pentest_index = _read_json(api, repo, "pentest/index.json", DATA_BRANCH)
    pentest_runs = [r for r in runs if r["workflow"] == "factory-pentest"]
    auth_text = api.read_file(repo, "security/pentest-authorization.md", branch)

    apps = sorted({i["app"] for i in items if i["stage"] == "ready-to-release" and i["app"]} | {e["name"] for e in api.list_dir(repo, "releases", DATA_BRANCH) if e.get("type") == "dir"})
    report_files = sorted((e["name"] for e in api.list_dir(repo, "reports", DATA_BRANCH) if e.get("type") == "file" and re.match(r"^\d{4}-W\d{2}\.json$", str(e.get("name")))))
    report = None
    if report_files:
        data = _read_json(api, repo, f"reports/{report_files[-1]}", DATA_BRANCH)
        if isinstance(data, (dict, list)) and len(json.dumps(data)) <= 200000:
            report = {"name": report_files[-1], "data": pick_report(data)}

    upstream = cfg.get("upstream") or ""
    release = None
    if upstream and REPO_RE.match(upstream):
        rel = api.get(f"/repos/{upstream}/releases/latest")
        if isinstance(rel, dict):
            release = {"repo": upstream, "tag": clip(rel.get("tag_name"), 60), "url": rel.get("html_url") or "",
                       "published_at": rel.get("published_at"), "notes": clip(rel.get("body"), RELEASE_NOTES_MAX)}
    engine_version = (api.read_file(repo, "VERSION", branch) or "").strip().split("\n")[0]
    sync_prs = pick_sync_prs(api.get_all(f"/repos/{repo}/pulls?state=open&per_page=100", max_pages=1))

    stop_value = clip(cfg.get("stop") or "", 100)
    return {
        "version": VERSION,
        "generated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "schedule_minutes": int(cfg.get("schedule_minutes") or 15),
        "repo": {"owner": owner, "name": name, "default_branch": branch, "url": f"https://github.com/{repo}"},
        "stop": {"stopped": bool(stop_value), "value": stop_value},
        "items": items,
        "pulls": open_pulls,
        "runs": runs,
        "waiting_runs": waiting,
        "security": findings,
        "pentest": {"authorization": authorization_summary(auth_text, now) if auth_text is not None else None,
                    "runs": pentest_runs, "index_updated_at": pentest_index.get("updated_at") if isinstance(pentest_index, dict) and isinstance(pentest_index.get("updated_at"), str) else None},
        "releases": _releases(api, repo, apps),
        "report": report,
        "receipts": _receipts(api, repo),
        "activity": _activity(api, repo, now),
        "settings": settings,
        "runbooks": runbooks,
        "engine": {"version": clip(engine_version, 40), "upstream": release, "sync_prs": sync_prs},
        "setup": setup,
    }


def config_from_env(env):
    return {
        "repo": env["GITHUB_REPOSITORY"], "bot_login": env.get("FACTORY_BOT_LOGIN") or "github-actions[bot]",
        "stop": env.get("FACTORY_STOP", ""), "schedule_minutes": env.get("SNAPSHOT_MINUTES") or 15,
        "config_path": env.get("CONFIG_PATH", ""), "upstream": env.get("ENGINE_UPSTREAM", ""), "identity": env.get("FACTORY_IDENTITY", ""),
    }


def main(argv=None, env=None):
    env = os.environ if env is None else env
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", required=True, help="where to write snapshot.json")
    args = ap.parse_args(argv)
    for key in ("GITHUB_TOKEN", "GITHUB_REPOSITORY"):
        if not env.get(key):
            print(f"{key} is required", file=sys.stderr)
            return 2
    cfg = config_from_env(env)
    api = Api(env["GITHUB_TOKEN"], env.get("GITHUB_API_URL") or "https://api.github.com", cfg["repo"])
    snapshot = build(api, cfg)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(snapshot, f, indent=1, sort_keys=True)
        f.write("\n")
    print(f"snapshot: {len(snapshot['items'])} items, {len(snapshot['pulls'])} open pull requests, {len(snapshot['runs'])} runs, generated {snapshot['generated_at']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
