#!/usr/bin/env python3
"""rescan_check: prove a security fix. The scanner that found the finding must no longer report it.

Env: WORKSPACE, RESULT_PATH, INPUT_JSON (its `finding` is the normalised finding, `repo.test` the test command).
Optional: FACTORY_RESCAN_OPTIONAL=1 lets a missing scanner pass with a warning; FACTORY_COMMAND_TIMEOUT_S (default 1200).
Steps, for a success result:
1. The change must not suppress the finding (nosemgrep, nosec, gitleaks:allow, trivy:ignore, ignore files).
2. Dependency finding: a major upgrade is refused ("major upgrade needs a spec").
3. Re-run the scanner named in finding.tool on WORKSPACE with the vuln-scan bundle's own scan.sh and normalise its
   report with its main.py (both found through ENGINE_PATH), so fingerprints are the same ones. It passes only when the fingerprint
   is gone and the finding is not reported at the same place any more. A scanner that is not installed fails, unless
   optional. A tool with no local scanner (for example a pen test) is skipped with a note.
4. Run the repo's test command (INPUT_JSON repo.test) when there is one.
Exit 0 = ok, 1 = problem (printed).
"""
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

# finding.tool -> (binary, name scan.sh knows it by). The commands live in the vuln-scan bundle's scan.sh.
SCANNERS = {
    "semgrep": ("semgrep", "semgrep"),
    "osv-scanner": ("osv-scanner", "osv-scanner"),
    "gitleaks": ("gitleaks", "gitleaks"),
    "trivy": ("trivy", "trivy-config"),
    "trivy-config": ("trivy", "trivy-config"),
}
SUPPRESSION = re.compile(r"nosemgrep|nosec|gitleaks:allow|trivy:ignore", re.IGNORECASE)
IGNORE_FILES = {".semgrepignore", ".gitleaksignore", ".trivyignore", ".trivyignore.yaml"}


def fail(*lines):
    print("rescan_check FAILED: " + "\n".join(lines))
    print("PROOF: FAILED, " + lines[0])
    return 1


def vuln_scan_dir():
    """The vuln-scan bundle folder of the engine: its main.py normalises findings, its scan.sh runs the scanners."""
    engine = os.environ.get("ENGINE_PATH")
    candidates = ([Path(engine) / "bundles" / "vuln-scan"] if engine else []) + [Path(__file__).resolve().parents[2] / "vuln-scan"]
    for path in candidates:
        if (path / "main.py").is_file() and (path / "scan.sh").is_file():
            return path
    raise ScanError("the vuln-scan bundle (bundles/vuln-scan/main.py and scan.sh) was not found")


def load_vuln_scan():
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location("vuln_scan_main", vuln_scan_dir() / "main.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def major(version):
    m = re.match(r"\s*[v=^~]*(\d+)", str(version or ""))
    return int(m.group(1)) if m else None


def is_major_bump(finding):
    old, new = major(finding.get("installed_version")), major(finding.get("fixed_version"))
    return bool(finding.get("package")) and old is not None and new is not None and new > old


def git(workspace, *args):
    return subprocess.run(["git", "-C", str(workspace), *args], capture_output=True, text=True)


def find_suppression(workspace):
    """Return a problem text when the change adds a suppression comment or touches a scanner ignore file."""
    diff = git(workspace, "diff", "HEAD", "-U0")
    for line in diff.stdout.splitlines():
        if line.startswith("+") and not line.startswith("+++") and SUPPRESSION.search(line):
            return "the change adds a suppression comment instead of fixing the finding: " + line[1:].strip()[:120]
    status = git(workspace, "status", "--porcelain", "-z", "-uall").stdout
    for entry in status.split("\0"):
        if len(entry) > 3 and Path(entry[3:]).name in IGNORE_FILES:
            return f"the change edits {entry[3:]}; do not hide a finding with an ignore file"
    return None


class ScanError(Exception):
    pass


def run_scanner(tool, workspace, repo):
    """Run vuln-scan's scan.sh for this one tool on the workspace and normalise the output with vuln-scan's main.py.
    Return the findings it reports. Raises ScanError."""
    scan_name = SCANNERS[tool][1]
    directory = vuln_scan_dir()
    vuln_scan = load_vuln_scan()
    timeout = int(os.environ.get("FACTORY_COMMAND_TIMEOUT_S") or 1200)
    with tempfile.TemporaryDirectory() as tmp:
        try:
            subprocess.run(["bash", str(directory / "scan.sh"), str(workspace), tmp, scan_name],
                           capture_output=True, text=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            raise ScanError(f"{tool} timed out after {timeout} s")
        findings, _, failures = vuln_scan.collect(tmp, repo or "", "now", root=str(workspace))
        if failures:
            raise ScanError(f"{tool} did not produce a usable report: " + "; ".join(f"{k}: {v}" for k, v in failures.items()))
        return findings


def still_reported(finding, reported):
    """Return the rescanned finding that is the same one, or None. Same fingerprint, or the same place: a dependency at
    the same installed version, or the same rule in the same file (a patch that moves the code changes the fingerprint)."""
    for item in reported:
        if item.get("fingerprint") == finding.get("fingerprint"):
            return item
        if finding.get("package"):
            if item.get("package") == finding.get("package") and item.get("installed_version") == finding.get("installed_version"):
                return item
        elif item.get("rule_id") == finding.get("rule_id") and item.get("path") == finding.get("path"):
            return item
    return None


def run_tests(command, workspace):
    timeout = int(os.environ.get("FACTORY_COMMAND_TIMEOUT_S") or 1200)
    try:
        proc = subprocess.run(["bash", "-c", command], cwd=str(workspace), capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return False, f"timed out after {timeout} s"
    return proc.returncode == 0, "\n".join((proc.stdout + proc.stderr).strip().splitlines()[-8:])


def main():
    workspace = os.environ.get("WORKSPACE") or os.getcwd()
    try:
        result = json.loads(Path(os.environ["RESULT_PATH"]).read_text(encoding="utf-8"))
        data = json.loads(Path(os.environ["INPUT_JSON"]).read_text(encoding="utf-8"))
    except (KeyError, OSError, ValueError) as exc:
        return fail(f"cannot read RESULT_PATH or INPUT_JSON: {exc}")
    if result.get("status") != "success":
        print("rescan_check: result is not a success, skipped")
        print("PROOF: skipped, the result is not a success")
        return 0
    finding = data.get("finding")
    if not isinstance(finding, dict) or not finding.get("tool"):
        return fail("the input has no finding with a tool, so there is nothing to rescan")

    problem = find_suppression(workspace)
    if problem:
        return fail(problem)
    if is_major_bump(finding):
        return fail(f"major upgrade needs a spec: {finding['package']} {finding.get('installed_version')} to "
                    f"{finding.get('fixed_version')} changes the major version.")

    tool = str(finding["tool"])
    proof = f"{tool} finding {finding.get('fingerprint')}: reported before, rescan skipped"
    if tool not in SCANNERS:
        print(f"rescan_check: no local scanner for tool '{tool}', rescan skipped")
        proof = f"{tool} finding {finding.get('fingerprint')}: no local scanner, rescan skipped"
    elif shutil.which(SCANNERS[tool][0]) is None:
        if os.environ.get("FACTORY_RESCAN_OPTIONAL") == "1":
            print(f"rescan_check: WARNING {SCANNERS[tool][0]} is not installed; rescan skipped (FACTORY_RESCAN_OPTIONAL=1)")
            proof = f"{tool} finding {finding.get('fingerprint')}: scanner not installed, rescan skipped"
        else:
            return fail(f"the scanner '{SCANNERS[tool][0]}' is not installed, so the fix cannot be proved. "
                        "Install it on the runner, or set FACTORY_RESCAN_OPTIONAL=1 to accept an unproved fix.")
    else:
        try:
            reported = run_scanner(tool, workspace, finding.get("repo"))
        except ScanError as exc:
            return fail(str(exc))
        hit = still_reported(finding, reported)
        if hit:
            where = hit.get("path") or hit.get("package") or ""
            return fail(f"{tool} still reports the finding (rule {hit.get('rule_id') or finding.get('rule_id')}, {where}); the fix did not remove it.")
        print(f"rescan_check: {tool} no longer reports fingerprint {finding.get('fingerprint')}")
        proof = f"{tool} finding {finding.get('fingerprint')}: reported before, gone after the fix"

    test = (data.get("repo") or {}).get("test")
    if isinstance(test, str) and test.strip():
        passed, output = run_tests(test, workspace)
        if not passed:
            return fail(f"the repo test command fails: {test}", output)
        print(f"rescan_check: test command passed: {test}")
        proof += f"; tests passed `{test}`"
    print("rescan_check: ok")
    print(f"PROOF: {proof}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
