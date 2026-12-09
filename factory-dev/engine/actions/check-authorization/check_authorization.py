#!/usr/bin/env python3
"""check-authorization (CONTRACTS.md section 23): refuses a pen test unless the authorization file is valid.

Two parts: pure functions (parse and validate the document, judge the approval; unit-tested) and a thin
GitHub API shell. Everything fails closed: any doubt, any API error, any missing permission is a refusal.
The approving team and the scope hosts come only from factory.yml (CODEOWNERS protects it), never from the file under review.
Env: GITHUB_TOKEN, GITHUB_REPOSITORY, CONFIG_JSON (the factory.yml as JSON), AUTH_PATH (default
security/pentest-authorization.md), OUTPUT_FILE (where the validated JSON goes). Needs PyYAML.
"""
import base64
import ipaddress
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

import yaml

DEFAULT_PATH = "security/pentest-authorization.md"
ALWAYS_FORBIDDEN = ["dos", "data-destruction", "persistence", "social-engineering"]
TEAM_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


class Refused(Exception):
    """The authorization cannot be confirmed; the message says why."""


# ---------------------------------------------------------------- pure: the document

def front_matter(text):
    """The YAML between the first two `---` lines, as a dict."""
    match = re.match(r"\A\s*---\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)", text or "", re.S)
    if not match:
        raise Refused("the file has no YAML front matter (--- ... ---)")
    try:
        data = yaml.safe_load(match.group(1))
    except yaml.YAMLError as exc:
        raise Refused(f"the front matter is not valid YAML: {exc}")
    if not isinstance(data, dict):
        raise Refused("the front matter must be a YAML mapping")
    return data


def to_time(value, name):
    """A datetime (UTC) from a YAML timestamp or an ISO string; a time without a zone counts as UTC."""
    if isinstance(value, datetime):
        moment = value
    elif isinstance(value, str):
        try:
            moment = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            raise Refused(f"window.{name} is not an ISO time: {value!r}")
    else:
        raise Refused(f"window.{name} is missing or not a time")
    return moment.replace(tzinfo=timezone.utc) if moment.tzinfo is None else moment.astimezone(timezone.utc)


def text_list(value, name, required=True):
    if value is None and not required:
        return []
    if not isinstance(value, list) or not all(isinstance(v, str) and v.strip() for v in value) or (required and not value):
        raise Refused(f"{name} must be a non-empty list of strings" if required else f"{name} must be a list of strings")
    return [v.strip() for v in value]


def is_private_address(host):
    try:
        return ipaddress.ip_address(host).is_private
    except ValueError:
        return False


def target_host(url):
    """The host of an allowed target URL: https, or http on a private IP address. Raises Refused otherwise."""
    parts = urllib.parse.urlsplit(url)
    host = (parts.hostname or "").lower()
    if parts.username or parts.password:
        raise Refused(f"target {url} must not contain credentials")
    if not host:
        raise Refused(f"target {url} has no host")
    if parts.scheme == "https" or (parts.scheme == "http" and is_private_address(host)):
        return host
    raise Refused(f"target {url} must be https (http only on a private IP address)")


def scope_hosts(config):
    """The hosts of pentest.scope.hosts in factory.yml (port and scheme removed), lower case."""
    hosts = (((config or {}).get("pentest") or {}).get("scope") or {}).get("hosts")
    if not isinstance(hosts, list) or not hosts:
        raise Refused("factory.yml has no pentest.scope.hosts")
    out = set()
    for entry in hosts:
        value = str(entry).strip().lower()
        out.add(urllib.parse.urlsplit(value if "//" in value else "//" + value).hostname or value)
    return out


def required_team(config):
    """The team whose approval is required: `pentest.approved_by` in factory.yml (an org/slug). The authorization file
    itself is not trusted for this, because the pull request that is being approved can write anything into it."""
    team = ((config or {}).get("pentest") or {}).get("approved_by")
    if not isinstance(team, str) or not team.strip():
        raise Refused("factory.yml has no pentest.approved_by (the GitHub team whose approval a pen test needs)")
    team = team.strip()
    if team.upper().startswith("REPLACE") or team.startswith("OWNER/") or not TEAM_RE.match(team):
        raise Refused("pentest.approved_by in factory.yml must be a real GitHub team slug like org/security")
    return team


def validate_document(text, hosts, now, team):
    """Parse the file and check window and targets against `hosts` (set) at `now`. `team` is pentest.approved_by from
    factory.yml; the file's own approved_by is optional and must equal it. Returns the authorization dict."""
    data = front_matter(text)
    for key in ("owner", "emergency_contact"):
        if not isinstance(data.get(key), str) or not data[key].strip():
            raise Refused(f"{key} is missing")
        if data[key].strip().upper().startswith("REPLACE"):
            raise Refused(f"{key} still holds the template placeholder")
    if data.get("approved_by") is not None:
        claimed = str(data["approved_by"]).strip()
        if claimed.lower() != team.lower():
            raise Refused(f"approved_by in the authorization file ({claimed}) is not the team factory.yml requires ({team}); "
                          "remove it from the file or make it match pentest.approved_by")
    window = data.get("window")
    if not isinstance(window, dict):
        raise Refused("window {start, end} is missing")
    start, end = to_time(window.get("start"), "start"), to_time(window.get("end"), "end")
    if end <= start:
        raise Refused("window.end is not after window.start")
    if not start <= now < end:
        raise Refused(f"now ({now:%Y-%m-%d %H:%M}Z) is outside the window {start:%Y-%m-%d %H:%M}Z to {end:%Y-%m-%d %H:%M}Z")
    targets = text_list(data.get("targets"), "targets")
    target_hosts = [target_host(t) for t in targets]
    outside = sorted({h for h in target_hosts if h not in hosts})
    if outside:
        raise Refused("target host(s) not in pentest.scope.hosts: " + ", ".join(outside))
    techniques = text_list(data.get("techniques"), "techniques")
    forbidden = sorted(set(text_list(data.get("forbidden"), "forbidden", required=False)) | set(ALWAYS_FORBIDDEN))
    return {
        "owner": data["owner"].strip(),
        "approved_by": team,
        "targets": targets,
        "hosts": sorted(set(target_hosts)),
        "window": {"start": start.strftime("%Y-%m-%dT%H:%M:%SZ"), "end": end.strftime("%Y-%m-%dT%H:%M:%SZ")},
        "techniques": techniques,
        "forbidden": forbidden,
        "emergency_contact": data["emergency_contact"].strip(),
    }


# ---------------------------------------------------------------- pure: the approval

def approvers(reviews, pr_author, head_sha):
    """Logins whose latest review (by time) is APPROVED on the PR's final commit, minus the PR author.

    A later CHANGES_REQUESTED or DISMISSED review cancels an earlier approval; COMMENTED reviews are ignored."""
    latest = {}
    for review in sorted(reviews, key=lambda r: r.get("submitted_at") or ""):
        login = ((review.get("user") or {}).get("login") or "").lower()
        if login and review.get("state") in ("APPROVED", "CHANGES_REQUESTED", "DISMISSED"):
            latest[login] = review
    return sorted(login for login, r in latest.items()
                  if r["state"] == "APPROVED" and r.get("commit_id") == head_sha and login != (pr_author or "").lower())


def pick_pull(pulls, default_branch):
    """The merged pull request into the default branch among the PRs of a commit, else None."""
    for pull in pulls:
        if pull.get("merged_at") and (pull.get("base") or {}).get("ref") == default_branch:
            return pull
    return None


# ---------------------------------------------------------------- the GitHub API shell

class Api:
    def __init__(self, token, repo):
        self.token, self.repo = token, repo

    def get(self, path, params=None):
        url = "https://api.github.com" + path + ("?" + urllib.parse.urlencode(params) if params else "")
        request = urllib.request.Request(url, headers={"Authorization": f"Bearer {self.token}", "Accept": "application/vnd.github+json",
                                                       "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "factory-check-authorization"})
        with urllib.request.urlopen(request, timeout=30) as response:  # nosec: fixed https host
            return json.load(response)

    def pages(self, path):
        out = []
        for page in range(1, 6):
            chunk = self.get(path, {"per_page": 100, "page": page})
            out += chunk
            if len(chunk) < 100:
                break
        return out

    def is_team_member(self, team, login):
        org, slug = team.split("/", 1)
        try:
            data = self.get(f"/orgs/{org}/teams/{slug}/memberships/{urllib.parse.quote(login)}")
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return False
            raise Refused(f"cannot read membership of team {team} (HTTP {exc.code}): the token needs to read team membership (client-app with organization members: read, or client-token with read:org); the built-in token cannot")
        return data.get("state") == "active"


def fetch_and_check(api, config, path, now):
    """Read the file as merged, validate it, and confirm the merge was approved by the team. Returns the authorization."""
    repo = api.repo
    default_branch = api.get(f"/repos/{repo}")["default_branch"]
    commits = api.get(f"/repos/{repo}/commits", {"sha": default_branch, "path": path, "per_page": 1})
    if not commits:
        raise Refused(f"{path} does not exist on {default_branch}")
    sha = commits[0]["sha"]
    # The file as of the commit that last changed it, not whatever is checked out.
    doc = api.get(f"/repos/{repo}/contents/{urllib.parse.quote(path)}", {"ref": sha})
    text = base64.b64decode(doc["content"]).decode("utf-8")
    auth = validate_document(text, scope_hosts(config), now, required_team(config))

    pull = pick_pull(api.get(f"/repos/{repo}/commits/{sha}/pulls"), default_branch)
    if not pull:
        raise Refused(f"the last commit of {path} ({sha[:7]}) did not come from a merged pull request")
    author = (pull.get("user") or {}).get("login") or ""
    candidates = approvers(api.pages(f"/repos/{repo}/pulls/{pull['number']}/reviews"), author, pull["head"]["sha"])
    for login in candidates:
        if api.is_team_member(auth["approved_by"], login):
            auth["approval"] = {"pr": pull["number"], "commit": sha, "approved_by_login": login}
            return auth
    raise Refused(f"pull request #{pull['number']} has no approval of the final commit from a member of {auth['approved_by']} "
                  f"(the author's own approval does not count; approvers seen: {', '.join(candidates) or 'none'})")


def main():
    out = os.environ.get("OUTPUT_FILE") or "authorization.json"
    github_output = os.environ.get("GITHUB_OUTPUT")

    def finish(valid, reason, auth=None):
        if auth is not None:
            with open(out, "w", encoding="utf-8") as handle:
                json.dump(auth, handle, indent=2)
        if github_output:
            with open(github_output, "a", encoding="utf-8") as handle:
                handle.write(f"valid={'true' if valid else 'false'}\nreason={reason}\n")
                if auth is not None:
                    handle.write(f"authorization={json.dumps(auth, separators=(',', ':'))}\nauthorization_path={os.path.abspath(out)}\n")
        print(("Authorization valid: " if valid else "Pen test refused: ") + reason)
        return 0 if valid else 1

    try:
        config = json.loads(os.environ.get("CONFIG_JSON") or "{}")
        api = Api(os.environ["GITHUB_TOKEN"], os.environ["GITHUB_REPOSITORY"])
        auth = fetch_and_check(api, config, os.environ.get("AUTH_PATH") or DEFAULT_PATH, datetime.now(timezone.utc))
    except Refused as exc:
        return finish(False, str(exc).replace("\n", " "))
    except Exception as exc:  # any other doubt is a refusal too
        return finish(False, f"could not confirm the authorization ({type(exc).__name__}: {exc})".replace("\n", " "))
    return finish(True, f"{auth['owner']}, targets {', '.join(auth['hosts'])}, until {auth['window']['end']}, "
                        f"approved in #{auth['approval']['pr']} by {auth['approval']['approved_by_login']}", auth)


if __name__ == "__main__":
    sys.exit(main())
