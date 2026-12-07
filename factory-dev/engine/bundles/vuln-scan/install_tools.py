#!/usr/bin/env python3
"""Install the pinned scanners from tools.json (CONTRACTS.md section 16).

Usage: install_tools.py <bin-dir> <scanner> [<scanner> ...]
Scanner names: semgrep, osv-scanner, gitleaks, trivy-config (installs trivy).
Each download is checked against the checksums file published with the release. The bin dir is added to
$GITHUB_PATH when that is set. Standard library only.
"""
import hashlib
import json
import os
import stat
import subprocess
import sys
import tarfile
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
TOOL_FOR = {"trivy-config": "trivy"}


def render(template, version):
    return template.replace("{version}", version)


def checksum_for(checksums_text, name):
    """The sha256 listed for file `name` in a 'sha256  filename' checksums file, or None."""
    for line in checksums_text.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[1].lstrip("*") == name:
            return parts[0].lower()
    return None


def sha256_of(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def fetch(url, dest):
    urllib.request.urlretrieve(url, dest)  # nosec: https URLs from tools.json


def install_binary(spec, bin_dir, work_dir):
    url = render(spec["url"], spec["version"])
    name = url.rsplit("/", 1)[1]
    archive = os.path.join(work_dir, name)
    fetch(url, archive)
    sums = os.path.join(work_dir, name + ".sums")
    fetch(render(spec["checksums"], spec["version"]), sums)
    with open(sums, encoding="utf-8") as handle:
        want = checksum_for(handle.read(), name)
    if want is None:
        raise SystemExit(f"{name}: no checksum listed in {render(spec['checksums'], spec['version'])}")
    if sha256_of(archive) != want:
        raise SystemExit(f"{name}: checksum mismatch")
    target = os.path.join(bin_dir, spec["binary"])
    if name.endswith(".tar.gz"):
        with tarfile.open(archive) as tar:
            member = tar.getmember(spec["binary"])
            with tar.extractfile(member) as src, open(target, "wb") as dst:
                dst.write(src.read())
    else:
        with open(archive, "rb") as src, open(target, "wb") as dst:
            dst.write(src.read())
    os.chmod(target, os.stat(target).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def install_pip(spec, bin_dir):
    venv = os.path.join(bin_dir, ".semgrep-venv")
    subprocess.run([sys.executable, "-m", "venv", venv], check=True)
    subprocess.run([os.path.join(venv, "bin", "pip"), "install", "--quiet", f"{spec['pip']}=={spec['version']}"], check=True)
    link = os.path.join(bin_dir, spec["pip"])
    if not os.path.lexists(link):
        os.symlink(os.path.join(venv, "bin", spec["pip"]), link)


def main(argv):
    if len(argv) < 2:
        raise SystemExit(__doc__)
    bin_dir = os.path.abspath(argv[1])
    with open(os.path.join(HERE, "tools.json"), encoding="utf-8") as handle:
        tools = json.load(handle)
    os.makedirs(bin_dir, exist_ok=True)
    work_dir = os.path.join(bin_dir, ".download")
    os.makedirs(work_dir, exist_ok=True)
    for scanner in argv[2:]:
        tool = TOOL_FOR.get(scanner, scanner)
        spec = tools.get(tool)
        if not isinstance(spec, dict):
            print(f"::warning::unknown scanner '{scanner}', skipped")
            continue
        print(f"Installing {tool} {spec['version']}")
        if "pip" in spec:
            install_pip(spec, bin_dir)
        else:
            install_binary(spec, bin_dir, work_dir)
    if os.environ.get("GITHUB_PATH"):
        with open(os.environ["GITHUB_PATH"], "a", encoding="utf-8") as handle:
            handle.write(bin_dir + "\n")


if __name__ == "__main__":
    main(sys.argv)
