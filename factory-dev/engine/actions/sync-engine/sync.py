#!/usr/bin/env python3
"""sync-engine: open a PR in the client's engine mirror when the upstream engine has a newer release.

Environment:
  UPSTREAM         owner/repo of the upstream engine (the repo that publishes the releases)
  MIRROR           owner/repo of the client's engine mirror
  GH_TOKEN         token that can push branches (including workflow files) and open PRs in the mirror
  UPSTREAM_TOKEN   optional token that can read the upstream releases (default: no token, public repo)
  ALLOW_UNATTESTED "true" accepts a release whose build attestation cannot be read (default: refuse)

Steps: read VERSION from the mirror, read the latest upstream release, stop when it is not newer, download
factory-engine.tar.gz and SHA256SUMS, verify the checksum AND the release's build attestation, replace the mirror's files on a new branch and open a
PR whose body carries the release notes and flags "Permission changes" and "Breaking" sections.
CONTRACTS.md section 34, RELEASE.md section 4.

SHA256SUMS comes from the same release as the tarball, so on its own it only catches a damaged download. The build
attestation (made by release-engine.yml with actions/attest-build-provenance) says which repository, workflow and tag
built a file with that hash. It is read over the REST API (no gh needed): GET /repos/{o}/{r}/attestations/sha256:{digest}.
Limit: the Sigstore signature in the bundle is not checked here (that needs a Sigstore verifier); the check trusts what
GitHub's attestation store returns for the upstream repo over TLS. For a full check run `gh attestation verify` by hand.
"""
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

TARBALL = "factory-engine.tar.gz"
SUMS = "SHA256SUMS"
API = "https://api.github.com"
GIT_HOST = "https://github.com"
NO_CONTENT = {"", "none", "n/a", "na", "-", "- none", "- n/a", "nothing", "_none_", "no"}
ATTEST_WORKFLOW = ".github/workflows/release-engine.yml"
PROVENANCE_TYPES = ("https://slsa.dev/provenance/v1",)
FLAG_HEADINGS = {"permission changes": "Permission changes", "breaking": "Breaking"}


class SyncError(Exception):
    pass


class Unattested(SyncError):
    """No build attestation could be read (none stored, or the API is not reachable). allow_unattested may accept this."""


# ---- pure helpers (unit tested) ----

def parse_version(raw):
    m = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", (raw or "").strip())
    if not m:
        raise SyncError(f"not a version like v1.4.0: {raw!r}")
    return tuple(int(x) for x in m.groups())


def is_newer(latest, current):
    """True when latest is a higher version than current. An empty current (no VERSION yet) counts as 0.0.0."""
    return parse_version(latest) > (parse_version(current) if (current or "").strip() else (0, 0, 0))


def parse_sums(text):
    """SHA256SUMS text ('<hash>  <name>' per line, name may start with '*') -> {name: hash}."""
    sums = {}
    for line in text.splitlines():
        m = re.fullmatch(r"([0-9a-fA-F]{64})\s+\*?(\S+)", line.strip())
        if m:
            sums[m[2].lstrip("./")] = m[1].lower()
    return sums


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def verify_checksum(path, sums_text, name):
    """Raise SyncError unless SHA256SUMS lists `name` and the file at `path` has that hash."""
    expected = parse_sums(sums_text).get(name)
    if expected is None:
        raise SyncError(f"{SUMS} has no entry for {name}")
    actual = sha256_file(path)
    if actual != expected:
        raise SyncError(f"checksum mismatch for {name}: expected {expected}, got {actual}")
    return actual


def sections(notes):
    """Release notes -> {heading text lowercased: body text}. Headings are markdown '#' lines."""
    found, current, buf = {}, None, []
    for line in (notes or "").splitlines():
        m = re.match(r"^#{1,6}\s+(.*?)\s*#*\s*$", line)
        if m:
            if current is not None:
                found[current] = "\n".join(buf).strip()
            current, buf = m[1].strip().lower(), []
        elif current is not None:
            buf.append(line)
    if current is not None:
        found[current] = "\n".join(buf).strip()
    return found


def flags(notes):
    """Names of the 'Permission changes' / 'Breaking' sections that say something other than 'none'."""
    out = []
    for heading, body in sections(notes).items():
        for key, label in FLAG_HEADINGS.items():
            if heading.startswith(key) and label not in out:
                text = re.sub(r"^[\s*_.]+|[\s*_.]+$", "", body.lower())
                if text not in NO_CONTENT:
                    out.append(label)
    return [label for label in FLAG_HEADINGS.values() if label in out]


def pr_title(new):
    return f"Update the engine to {new}"


def pr_body(current, new, notes, checksum, attestation=None):
    """attestation: None (not checked, old callers), a description (verified) or '' (missing and accepted)."""
    lines = [f"Updates the engine mirror from {current or 'no version'} to {new}.", ""]
    found = flags(notes)
    if found or attestation == "":
        lines.append("**Read before merging**")
        if attestation == "":
            lines.append("- **Not attested:** no build attestation could be read for this release and `allow_unattested` was set. Only the checksum from the same release was checked.")
        if "Permission changes" in found:
            lines.append("- **Permission changes:** an org owner must approve the new App permissions before this is merged (RELEASE.md section 6).")
        if "Breaking" in found:
            lines.append("- **Breaking:** this release changes `factory.yml`, workflow inputs or permissions; follow the notes below.")
        lines.append("")
    lines += [f"The tarball matched `SHA256SUMS` (sha256 `{checksum}`).", ""]
    if attestation:
        lines += [f"The build attestation matched: {attestation}.", ""]
    lines += ["## Release notes", "", (notes or "").strip()[:60000] or "No release notes."]
    return "\n".join(lines) + "\n"


def safe_extract(tar_path, dest):
    """Unpack into dest, refusing absolute paths, '..' and links."""
    dest = Path(dest).resolve()
    with tarfile.open(tar_path, "r:gz") as tar:
        members = tar.getmembers()
        for m in members:
            target = (dest / m.name).resolve()
            if m.issym() or m.islnk() or not (target == dest or dest in target.parents):
                raise SyncError(f"unsafe entry in the tarball: {m.name}")
        for m in members:
            if hasattr(tarfile, "data_filter"):
                tar.extract(m, dest, filter="data")
            else:
                tar.extract(m, dest)


def statement_of(attestation):
    """The in-toto statement inside an attestation's DSSE envelope, or None when it cannot be read."""
    try:
        payload = attestation["bundle"]["dsseEnvelope"]["payload"]
        statement = json.loads(base64.b64decode(payload))
    except (KeyError, TypeError, ValueError):
        return None
    return statement if isinstance(statement, dict) else None


def attestation_problem(statement, digest, upstream, tag):
    """None when the statement is a provenance for `digest` built by release-engine.yml of `upstream` at tag `tag`;
    else the reason it does not match."""
    if not statement:
        return "the attestation cannot be read"
    if statement.get("predicateType") not in PROVENANCE_TYPES:
        return f"unexpected predicate type {statement.get('predicateType')!r}"
    subjects = statement.get("subject") if isinstance(statement.get("subject"), list) else []
    if not any(isinstance(x, dict) and str((x.get("digest") or {}).get("sha256", "")).lower() == digest for x in subjects):
        return "it is for a different file (the digest does not match)"
    predicate = statement.get("predicate") if isinstance(statement.get("predicate"), dict) else {}
    build = predicate.get("buildDefinition") if isinstance(predicate.get("buildDefinition"), dict) else {}
    params = build.get("externalParameters") if isinstance(build.get("externalParameters"), dict) else {}
    workflow = params.get("workflow") if isinstance(params.get("workflow"), dict) else {}
    repository = str(workflow.get("repository") or "").rstrip("/").lower()
    if repository != f"{GIT_HOST}/{upstream}".lower():
        return f"built in {workflow.get('repository') or 'an unknown repository'}, not {upstream}"
    if workflow.get("path") != ATTEST_WORKFLOW:
        return f"built by workflow {workflow.get('path') or 'unknown'}, not {ATTEST_WORKFLOW}"
    if workflow.get("ref") != f"refs/tags/{tag}":
        return f"built from {workflow.get('ref') or 'an unknown ref'}, not refs/tags/{tag}"
    return None


def verify_attestations(attestations, digest, upstream, tag):
    """Raise SyncError unless at least one attestation matches. Returns a short description of the one that did."""
    problems = []
    for attestation in attestations:
        problem = attestation_problem(statement_of(attestation), digest, upstream, tag)
        if problem is None:
            return f"built by {ATTEST_WORKFLOW} in {upstream} at refs/tags/{tag}"
        problems.append(problem)
    raise SyncError("no build attestation matches this release: " + "; ".join(problems or ["none given"]))


# ---- GitHub access ----

class _DropAuthOnRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is not None and urllib.parse.urlparse(newurl).netloc != urllib.parse.urlparse(req.full_url).netloc:
            new.headers.pop("Authorization", None)
        return new


def request(url, token="", method="GET", body=None, accept="application/vnd.github+json"):
    headers = {"Accept": accept, "User-Agent": "factory-sync-engine", "X-GitHub-Api-Version": "2022-11-28"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    opener = urllib.request.build_opener(_DropAuthOnRedirect)
    try:
        with opener.open(req, timeout=60) as resp:
            return resp.read()
    except urllib.error.HTTPError as e:
        raise SyncError(f"{method} {url} -> HTTP {e.code}") from e


def api_json(path, token, **kw):
    return json.loads(request(f"{API}{path}", token, **kw) or b"null")


def fetch_attestations(upstream, digest, token):
    """The attestations GitHub stores for this file hash. Unattested when there are none or the API cannot be reached."""
    try:
        data = api_json(f"/repos/{upstream}/attestations/sha256:{digest}", token)
    except SyncError as e:
        raise Unattested(str(e)) from e
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise Unattested(f"attestation API not reachable: {e}") from e
    found = data.get("attestations") if isinstance(data, dict) else None
    if not isinstance(found, list) or not found:
        raise Unattested(f"GitHub has no attestation for sha256:{digest}")
    return found


def check_attestation(upstream, digest, tag, token, allow_unattested=False, fetch=None):
    """Returns a description when the attestation matches, '' when it is missing and allow_unattested accepted that.
    A missing or unreadable attestation fails closed. An attestation that does not match always fails."""
    try:
        found = (fetch or fetch_attestations)(upstream, digest, token)
    except Unattested as e:
        if allow_unattested:
            print(f"::warning::No build attestation could be read ({e}); continuing because allow_unattested is true.")
            return ""
        raise SyncError(f"cannot verify the build attestation of {tag} ({e}). Refusing. "
                        "Set allow_unattested: true only if you accept a release that is not attested.") from e
    return verify_attestations(found, digest, upstream, tag)


def mirror_version(mirror, token):
    try:
        data = api_json(f"/repos/{mirror}/contents/VERSION", token)
    except SyncError as e:
        if "HTTP 404" in str(e):
            return ""
        raise
    return base64.b64decode(data["content"]).decode().strip()


def download_asset(release, name, dest, token):
    for asset in release.get("assets", []):
        if asset["name"] == name:
            Path(dest).write_bytes(request(asset["url"], token, accept="application/octet-stream"))
            return
    raise SyncError(f"release {release.get('tag_name')} has no asset {name}")


def git(args, cwd, token=None):
    cmd = ["git"]
    if token:
        basic = base64.b64encode(f"x-access-token:{token}".encode()).decode()
        cmd += ["-c", f"http.extraheader=Authorization: basic {basic}"]
    out = subprocess.run(cmd + args, cwd=cwd, capture_output=True, text=True, check=False)
    if out.returncode != 0:
        raise SyncError(f"git {args[0]} failed: {out.stderr.strip().replace(token or chr(0), '***')}")
    return out.stdout


def replace_tree(repo_dir, new_tree):
    for child in Path(repo_dir).iterdir():
        if child.name == ".git":
            continue
        shutil.rmtree(child) if child.is_dir() else child.unlink()
    for child in Path(new_tree).iterdir():
        dest = Path(repo_dir) / child.name
        shutil.copytree(child, dest) if child.is_dir() else shutil.copy2(child, dest)


def sync(upstream, mirror, token, upstream_token="", allow_unattested=False):
    current = mirror_version(mirror, token)
    release = api_json(f"/repos/{upstream}/releases/latest", upstream_token)
    latest = release["tag_name"]
    if not is_newer(latest, current):
        print(f"::notice::The mirror is on {current}; the latest upstream release is {latest}. Nothing to do.")
        return None
    branch = f"sync-engine/{latest}"
    owner = mirror.split("/")[0]
    existing = api_json(f"/repos/{mirror}/pulls?state=all&head={urllib.parse.quote(owner + ':' + branch)}", token)
    if existing:
        print(f"::notice::A pull request for {latest} already exists: {existing[0]['html_url']}")
        return existing[0]["html_url"]
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        download_asset(release, TARBALL, tmp / TARBALL, upstream_token)
        download_asset(release, SUMS, tmp / SUMS, upstream_token)
        checksum = verify_checksum(tmp / TARBALL, (tmp / SUMS).read_text(), TARBALL)
        attestation = check_attestation(upstream, checksum, latest, upstream_token, allow_unattested)
        safe_extract(tmp / TARBALL, tmp / "new")
        base = api_json(f"/repos/{mirror}", token)["default_branch"]
        clone = tmp / "mirror"
        git(["clone", "--depth", "1", "--branch", base, f"{GIT_HOST}/{mirror}.git", str(clone)], tmp, token)
        git(["checkout", "-b", branch], clone)
        replace_tree(clone, tmp / "new")
        git(["add", "-A"], clone)
        if not git(["status", "--porcelain"], clone).strip():
            raise SyncError(f"{latest} makes no change to the mirror (is its VERSION file missing?)")
        git(["-c", "user.name=factory-sync-engine", "-c", "user.email=noreply@users.noreply.github.com",
             "commit", "-q", "-m", pr_title(latest)], clone)
        git(["push", "origin", branch], clone, token)
    pr = api_json(f"/repos/{mirror}/pulls", token, method="POST", body={
        "title": pr_title(latest), "head": branch, "base": base,
        "body": pr_body(current, latest, release.get("body") or "", checksum, attestation)})
    print(f"Opened {pr['html_url']}")
    return pr["html_url"]


def main():
    upstream = os.environ.get("UPSTREAM", "").strip()
    mirror = os.environ.get("MIRROR", "").strip()
    token = os.environ.get("GH_TOKEN", "")
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", upstream) or not re.fullmatch(r"[\w.-]+/[\w.-]+", mirror):
        print("::error::UPSTREAM and MIRROR must be owner/repo", file=sys.stderr)
        return 1
    if not token:
        print("::error::GH_TOKEN is empty", file=sys.stderr)
        return 1
    try:
        allow_unattested = os.environ.get("ALLOW_UNATTESTED", "").strip().lower() == "true"
        url = sync(upstream, mirror, token, os.environ.get("UPSTREAM_TOKEN", ""), allow_unattested)
    except SyncError as e:
        print(f"::error::sync-engine: {e}", file=sys.stderr)
        return 1
    out = os.environ.get("GITHUB_OUTPUT")
    if out and url:
        with open(out, "a", encoding="utf-8") as f:
            f.write(f"pr_url={url}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
