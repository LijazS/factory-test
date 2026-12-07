#!/usr/bin/env python3
"""Import open Dependabot and code-scanning alerts of one repo into alerts.json (CONTRACTS.md section 17).

Usage: import_alerts.py <owner/name> <out-file>      env: GH_TOKEN, GITHUB_API_URL (optional)
Writes {"dependabot": [...] | null, "code_scanning": [...] | null}. A source the token cannot read (403, 404, or any
other error) is null and is skipped with a notice; main.py then leaves that source's findings alone. Always exits 0.
"""
import json
import os
import sys
import urllib.error
import urllib.request

MAX_PAGES = 10
SOURCES = {"dependabot": "dependabot/alerts", "code_scanning": "code-scanning/alerts"}


def fetch(url, token):
    """GET a JSON list. Returns (status, data); data is None unless the status is 200."""
    request = urllib.request.Request(url, headers={
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "factory-vuln-scan",
    })
    try:
        with urllib.request.urlopen(request, timeout=30) as res:
            return res.status, json.load(res)
    except urllib.error.HTTPError as exc:
        return exc.code, None
    except (urllib.error.URLError, OSError, ValueError):
        return 0, None


def import_alerts(repo, token, api="https://api.github.com", get=fetch, log=print):
    out = {}
    for key, path in SOURCES.items():
        alerts, skipped = [], None
        for page in range(1, MAX_PAGES + 1):
            status, data = get(f"{api}/repos/{repo}/{path}?state=open&per_page=100&page={page}", token)
            if status != 200 or not isinstance(data, list):
                skipped = status
                break
            alerts += data
            if len(data) < 100:
                break
        if skipped is not None:
            log(f"::notice::{key} alerts for {repo} skipped (HTTP {skipped or 'error'})")
            out[key] = None
        else:
            log(f"{key}: {len(alerts)} open alert(s) for {repo}")
            out[key] = alerts
    return out


def main(argv):
    if len(argv) != 3:
        raise SystemExit(__doc__)
    api = os.environ.get("GITHUB_API_URL") or "https://api.github.com"
    result = import_alerts(argv[1], os.environ.get("GH_TOKEN", ""), api)
    os.makedirs(os.path.dirname(os.path.abspath(argv[2])), exist_ok=True)
    with open(argv[2], "w", encoding="utf-8") as handle:
        json.dump(result, handle)


if __name__ == "__main__":
    main(sys.argv)
