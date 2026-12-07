"""Tests for the sec-fix and qa bundles: manifests, rescan_check, holdout_check and golden cases (fake runtime)."""
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

from test_dev_bugfix import ENGINE, BUNDLES, BUNDLE_SCHEMA, RESULT_SCHEMA, TmpTestCase, load_module, make_repo, run_script, runner, write

VULN_SCAN = BUNDLES / "vuln-scan" / "main.py"
RESCAN = BUNDLES / "sec-fix" / "checks" / "rescan_check.py"
POC_CHECK = BUNDLES / "sec-fix" / "checks" / "poc_check.py"
HOLDOUT = BUNDLES / "qa" / "checks" / "holdout_check.py"

# A scanner stand-in: writes FAKE_SCAN_HIT to the report path when FAKE_SCAN_FILE (in the cwd) contains FAKE_SCAN_NEEDLE,
# else FAKE_SCAN_CLEAN (to stdout when there is no output flag, as osv-scanner is run). FAKE_SCAN_EXIT sets the exit code
# (and no report is written for 2 or more).
FAKE_SCANNER = """#!/usr/bin/env python3
import os, sys
args = sys.argv[1:]
out = None
for flag in ("--output", "--report-path"):
    if flag in args:
        out = args[args.index(flag) + 1]
code = int(os.environ.get("FAKE_SCAN_EXIT", "0"))
if code >= 2:
    sys.stderr.write("scanner exploded\\n")
    sys.exit(code)
try:
    hit = os.environ["FAKE_SCAN_NEEDLE"] in open(os.environ["FAKE_SCAN_FILE"]).read()
except OSError:
    hit = False
text = os.environ["FAKE_SCAN_HIT" if hit else "FAKE_SCAN_CLEAN"]
if out:
    open(out, "w").write(text)
else:
    sys.stdout.write(text)
sys.exit(code)
"""

OSV_HIT = json.dumps({"results": [{"source": {"path": "requirements.txt"}, "packages": [
    {"package": {"name": "requests", "version": "2.19.0"}, "vulnerabilities": [{"id": "CVE-2018-18074", "aliases": ["GHSA-x84v-xcm2-53pg"]}]}]}]})
OSV_CLEAN = json.dumps({"results": []})
SARIF_CLEAN = json.dumps({"runs": [{"results": []}]})


def sarif_hit(rule, path, line):
    return json.dumps({"runs": [{"results": [{"ruleId": rule, "locations": [
        {"physicalLocation": {"artifactLocation": {"uri": path}, "region": {"startLine": line}}}]}]}]})


def case_input(bundle, case):
    return json.loads((BUNDLES / bundle / "tests" / case / "input.json").read_text())


class FakeScannerCase(TmpTestCase):
    """Puts fake scanner binaries on PATH (a folder with only them, git and bash)."""

    def setUp(self):
        super().setUp()
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        for name in ("osv-scanner", "gitleaks", "semgrep", "trivy"):
            path = self.bin / name
            path.write_text(FAKE_SCANNER)
            path.chmod(path.stat().st_mode | stat.S_IEXEC)
        self.base = self.tmp / "base-bin"  # git and bash only: the "scanner not installed" PATH
        self.base.mkdir()
        for name in ("git", "bash", "sh", "env", "cp", "mkdir", "grep", "cat", "sed", "dirname", "true", "rm"):
            found = shutil.which(name)
            if found:
                os.symlink(found, self.base / name)
        os.symlink(sys.executable, self.base / "python3")
        self._env = dict(os.environ)
        self.addCleanup(self._restore_env)
        os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
        os.environ.pop("FACTORY_RESCAN_OPTIONAL", None)

    def _restore_env(self):
        os.environ.clear()
        os.environ.update(self._env)

    def with_scanners(self, **fake):
        os.environ["PATH"] = f"{self.bin}{os.pathsep}{self.base}"
        os.environ.update({k.upper(): v for k, v in fake.items()})

    def without_scanners(self):
        os.environ["PATH"] = str(self.base)


class ManifestTests(unittest.TestCase):
    def test_manifests_valid_and_files_exist(self):
        for name, stage in (("sec-fix", "fix"), ("qa", "verify")):
            with self.subTest(bundle=name):
                base = BUNDLES / name
                manifest = yaml.safe_load((base / "bundle.yml").read_text())
                self.assertEqual(runner._schema_errors(manifest, BUNDLE_SCHEMA), [])
                self.assertEqual((manifest["name"], manifest["stage"], manifest["runtime"]["agent"]), (name, stage, "claude-code"))
                self.assertTrue((base / "README.md").is_file())
                self.assertTrue((base / manifest["prompt"]).is_file())
                for rel in manifest["tests"]:
                    for file in ("input.json", "fake_result.json", "expected.json"):
                        self.assertTrue((base / rel / file).is_file(), f"{rel}/{file}")
                for check in manifest["checks"]:
                    self.assertTrue((base / "checks" / f"{check}.py").is_file(), check)
                text = (base / manifest["prompt"]).read_text()
                for key in manifest["inputs"]["required"] + manifest["inputs"]["optional"]:
                    if key == "config":
                        continue  # the bundle runner needs it; the prompt does not show it
                    self.assertIn("{{" + key + "}}", text, key)

    def test_sec_fix_matches_the_contract(self):
        manifest = yaml.safe_load((BUNDLES / "sec-fix" / "bundle.yml").read_text())
        self.assertEqual(manifest["checks"], ["repo_commands", "slop_guard", "rescan_check", "poc_check"])
        self.assertEqual(manifest["inputs"]["required"], ["work_item", "config", "app", "repo", "finding"])
        self.assertIn(".github/workflows/**", manifest["permissions"]["can_edit"]["deny_paths"])
        text = (BUNDLES / "sec-fix" / "prompt.md").read_text()
        for words in ("major upgrade needs a spec", "lowest version", "Rotate this secret", "needs_human", "nosemgrep", "poc_test", "live `target`"):
            self.assertIn(words, text)
        for name in ("repo_commands.py", "slop_guard.py"):
            self.assertEqual((BUNDLES / "bugfix" / "checks" / name).read_text(), (BUNDLES / "sec-fix" / "checks" / name).read_text())

    def test_qa_is_read_only_and_writes_to_the_holdout_folder(self):
        manifest = yaml.safe_load((BUNDLES / "qa" / "bundle.yml").read_text())
        self.assertEqual(manifest["permissions"]["can_edit"]["deny_paths"], ["**"])
        self.assertEqual(manifest["permissions"]["max_files_changed"], 0)
        self.assertEqual(manifest["inputs"]["required"], ["work_item", "config", "app", "repo", "spec_dir"])
        text = (BUNDLES / "qa" / "prompt.md").read_text()
        for words in ("$OUTPUT_DIR/holdout/<app>/<repo-name>/", "APP_DIR", "FAIL: <test name>"):
            self.assertIn(words, text)


def fp(finding):
    """The fingerprint the way the vuln-scan bundle computes it."""
    vs = load_module(VULN_SCAN, "vuln_scan_under_test")
    return vs.fingerprint(finding["tool"], finding["rule_id"], finding["repo"], finding.get("path") or "",
                          f"L{finding.get('line') or 0}", finding.get("package"), finding.get("installed_version"))


class FingerprintTests(unittest.TestCase):
    def test_golden_inputs_carry_the_fingerprint_vuln_scan_computes(self):
        for case in ("sca-good", "sca-major", "secret-good"):
            finding = case_input("sec-fix", case)["finding"]
            self.assertEqual(finding["fingerprint"], fp(finding), case)
            self.assertRegex(finding["fingerprint"], r"^[0-9a-f]{16}$")

    def test_rescan_reads_reports_with_the_vuln_scan_normaliser(self):
        rc = load_module(RESCAN, "rescan_normaliser")
        vs = rc.load_vuln_scan()
        found = vs.osv_findings(json.loads(OSV_HIT), "acme/shop", "now")
        self.assertEqual(found[0]["fingerprint"], case_input("sec-fix", "sca-good")["finding"]["fingerprint"])


class RescanCheckTests(FakeScannerCase):
    def setUp(self):
        super().setUp()
        self.ws = make_repo(self.tmp / "ws", {"requirements.txt": "requests==2.19.0\n", "config.py": 'API_KEY = "EXAMPLE"\n'})
        self.rc = load_module(RESCAN, "rescan_under_test")

    def run_check(self, finding, test="", status="success"):
        (self.tmp / "result.json").write_text(json.dumps({"status": status, "summary": "s"}))
        data = {"finding": finding, "repo": {"name": "acme/shop", "test": test}}
        (self.tmp / "input.json").write_text(json.dumps(data))
        env = {"WORKSPACE": str(self.ws), "RESULT_PATH": str(self.tmp / "result.json"), "INPUT_JSON": str(self.tmp / "input.json")}
        return run_script(RESCAN, env, self.ws)

    def sca(self, **extra):
        finding = dict(case_input("sec-fix", "sca-good")["finding"], **extra)
        finding["fingerprint"] = fp(finding)
        return finding

    def secret(self, line=2):
        finding = dict(case_input("sec-fix", "secret-good")["finding"], line=line, path="config.py")
        finding["fingerprint"] = fp(finding)
        return finding

    def test_passes_when_the_scanner_no_longer_reports_the_finding(self):
        write(self.ws, "requirements.txt", "requests==2.20.0\n")
        self.with_scanners(fake_scan_file="requirements.txt", fake_scan_needle="requests==2.19.0",
                           fake_scan_hit=OSV_HIT, fake_scan_clean=OSV_CLEAN)
        code, out = self.run_check(self.sca(), test="grep -q 2.20.0 requirements.txt")
        self.assertEqual(code, 0, out)
        self.assertIn("no longer reports", out)
        self.assertIn("test command passed", out)
        proof = out.strip().splitlines()[-1]
        self.assertRegex(proof, r"^PROOF: osv-scanner finding [0-9a-f]+: reported before, gone after the fix; tests passed `grep -q 2\.20\.0 requirements\.txt`$")

    def test_fails_when_the_dependency_is_still_reported(self):
        self.with_scanners(fake_scan_file="requirements.txt", fake_scan_needle="requests==2.19.0",
                           fake_scan_hit=OSV_HIT, fake_scan_clean=OSV_CLEAN)
        code, out = self.run_check(self.sca())
        self.assertEqual(code, 1)
        self.assertIn("still reports the finding", out)

    def test_other_vulnerability_of_the_new_version_is_not_this_finding(self):
        write(self.ws, "requirements.txt", "requests==2.20.0\n")
        other = json.dumps({"results": [{"source": {"path": "requirements.txt"}, "packages": [
            {"package": {"name": "requests", "version": "2.20.0"}, "vulnerabilities": [{"id": "GHSA-other"}]}]}]})
        self.with_scanners(fake_scan_file="requirements.txt", fake_scan_needle="2.20.0", fake_scan_hit=other, fake_scan_clean=OSV_CLEAN)
        code, out = self.run_check(self.sca())
        self.assertEqual(code, 0, out)

    def test_code_finding_at_a_moved_line_is_still_the_same_finding(self):
        self.with_scanners(fake_scan_file="config.py", fake_scan_needle="EXAMPLE",
                           fake_scan_hit=sarif_hit("generic-api-key", "./config.py", 7), fake_scan_clean=SARIF_CLEAN)
        code, out = self.run_check(self.secret())
        self.assertEqual(code, 1)
        self.assertIn("still reports the finding", out)
        write(self.ws, "config.py", "API_KEY = ''\n")
        code, out = self.run_check(self.secret())
        self.assertEqual(code, 0, out)

    def test_missing_scanner_fails_with_a_clear_message_unless_optional(self):
        self.without_scanners()
        code, out = self.run_check(self.sca())
        self.assertEqual(code, 1)
        self.assertIn("'osv-scanner' is not installed", out)
        self.assertIn("FACTORY_RESCAN_OPTIONAL=1", out)
        os.environ["FACTORY_RESCAN_OPTIONAL"] = "1"
        code, out = self.run_check(self.sca(), test="true")
        self.assertEqual(code, 0, out)
        self.assertIn("WARNING", out)
        self.assertIn("test command passed", out)

    def test_optional_still_runs_the_tests(self):
        self.without_scanners()
        os.environ["FACTORY_RESCAN_OPTIONAL"] = "1"
        code, out = self.run_check(self.sca(), test="echo nope; exit 1")
        self.assertEqual(code, 1)
        self.assertIn("repo test command fails", out)

    def test_failing_tests_fail_the_check(self):
        self.with_scanners(fake_scan_file="requirements.txt", fake_scan_needle="never", fake_scan_hit=OSV_HIT, fake_scan_clean=OSV_CLEAN)
        code, out = self.run_check(self.sca(), test="echo FAIL: test_a; exit 1")
        self.assertEqual(code, 1)
        self.assertIn("repo test command fails", out)

    def test_scanner_crash_is_reported(self):
        self.with_scanners(fake_scan_exit="3", fake_scan_file="x", fake_scan_needle="x", fake_scan_hit="", fake_scan_clean="")
        code, out = self.run_check(self.sca())
        self.assertEqual(code, 1)
        self.assertIn("did not produce a usable report", out)
        self.assertIn("exit 3", out)

    def test_major_upgrade_is_refused_even_after_a_success(self):
        self.with_scanners(fake_scan_file="x", fake_scan_needle="x", fake_scan_hit=OSV_HIT, fake_scan_clean=OSV_CLEAN)
        code, out = self.run_check(self.sca(fixed_version="3.0.0"))
        self.assertEqual(code, 1)
        self.assertIn("major upgrade needs a spec", out)
        self.assertEqual(self.rc.major("v2.20"), 2)
        self.assertFalse(self.rc.is_major_bump({"package": "x", "installed_version": "2.1", "fixed_version": "2.9"}))

    def test_suppression_comments_and_ignore_files_are_refused(self):
        self.with_scanners(fake_scan_file="x", fake_scan_needle="never", fake_scan_hit=SARIF_CLEAN, fake_scan_clean=SARIF_CLEAN)
        write(self.ws, "config.py", 'API_KEY = "EXAMPLE"  # nosemgrep\n')
        code, out = self.run_check(self.secret())
        self.assertEqual(code, 1)
        self.assertIn("suppression comment", out)
        sh_reset(self.ws)
        write(self.ws, ".gitleaksignore", "config.py\n")
        code, out = self.run_check(self.secret())
        self.assertEqual(code, 1)
        self.assertIn("ignore file", out)

    def test_tool_without_a_local_scanner_is_skipped(self):
        self.without_scanners()
        finding = dict(self.sca(), tool="pentest", package=None)
        code, out = self.run_check(finding, test="true")
        self.assertEqual(code, 0, out)
        self.assertIn("no local scanner for tool 'pentest'", out)
        self.assertIn("no local scanner, rescan skipped; tests passed `true`", out.strip().splitlines()[-1])

    def test_missing_finding_and_non_success_result(self):
        code, out = self.run_check({})
        self.assertEqual(code, 1)
        self.assertIn("no finding", out)
        code, out = self.run_check(self.sca(), status="needs_human")
        self.assertEqual(code, 0)
        self.assertIn("skipped", out)


def sh_reset(ws):
    subprocess.run(["git", "-C", str(ws), "checkout", "--", "."], check=True, capture_output=True)
    subprocess.run(["git", "-C", str(ws), "clean", "-fdq"], check=True, capture_output=True)


class GoldenBase(FakeScannerCase):
    """Runs one golden case through the runner with the fake adapter, extended to copy out_files/ into OUTPUT_DIR."""

    def run_case(self, bundle, case, input_data=None, files=None):
        case_dir = BUNDLES / bundle / "tests" / case
        engine = self.tmp / "engine"
        shutil.copytree(BUNDLES / bundle, engine / "bundles" / bundle)
        shutil.copytree(BUNDLES / "vuln-scan", engine / "bundles" / "vuln-scan", ignore=shutil.ignore_patterns("__pycache__"))  # rescan_check imports its normaliser
        os.symlink(BUNDLES / "slop-guard", engine / "bundles" / "slop-guard")  # the real slop-guard; a missing one fails the check
        shutil.copytree(ENGINE / "runtime", engine / "runtime")
        with open(engine / "runtime" / "fake" / "run.sh", "a") as f:
            f.write('\nif [ -n "${FACTORY_FAKE_OUT_FILES:-}" ] && [ -d "$FACTORY_FAKE_OUT_FILES" ]; then\n'
                    '  cp -R "$FACTORY_FAKE_OUT_FILES"/. "$OUTPUT_DIR"/\nfi\n')
        manifest_path = engine / "bundles" / bundle / "bundle.yml"
        manifest = yaml.safe_load(manifest_path.read_text())
        manifest["runtime"]["agent"] = "fake"
        manifest_path.write_text(yaml.safe_dump(manifest))

        workspace = self.tmp / "workspace"
        if (case_dir / "base").is_dir():
            shutil.copytree(case_dir / "base", workspace)
        else:
            write(workspace, "README.md", "x\n")
        make_repo(workspace, {})
        input_path = case_dir / "input.json"
        if input_data is not None:
            input_path = self.tmp / "input.json"
            input_path.write_text(json.dumps(input_data))

        os.environ["FACTORY_FAKE_RESULT"] = str(case_dir / "fake_result.json")
        os.environ["FACTORY_FAKE_FILES"] = str(files or case_dir / "files")
        os.environ["FACTORY_FAKE_OUT_FILES"] = str(case_dir / "out_files")
        _, result = runner.run_bundle(f"core/{bundle}@1", input_path, engine, workspace, "", self.tmp / "rt")
        return result, workspace

    def check_expected(self, bundle, case, **kw):
        result, workspace = self.run_case(bundle, case, **kw)
        expected = json.loads((BUNDLES / bundle / "tests" / case / "expected.json").read_text())
        self.assertEqual(result["status"], expected["status"], json.dumps(result))
        for text in expected.get("summary_contains", []):
            self.assertIn(text.lower(), result["summary"].lower())
        details = " ".join(c["detail"] for c in result.get("checks", []))
        for text in expected.get("check_detail_contains", []):
            self.assertIn(text, details)
        passed = {c["name"] for c in result.get("checks", []) if c["passed"]}
        for name in expected.get("checks_passed", []):
            self.assertIn(name, passed, result.get("checks"))
        self.assertEqual(runner._schema_errors(result, RESULT_SCHEMA), [])
        return result, workspace


class SecFixGoldenTests(GoldenBase):
    def scanners_for_requests(self):
        self.with_scanners(fake_scan_file="requirements.txt", fake_scan_needle="requests==2.19.0",
                           fake_scan_hit=OSV_HIT, fake_scan_clean=OSV_CLEAN)

    def test_sca_upgrade_passes_all_checks(self):
        self.scanners_for_requests()
        result, workspace = self.check_expected("sec-fix", "sca-good")
        self.assertEqual(result["next"], "code-review")
        self.assertEqual((workspace / "requirements.txt").read_text(), "requests==2.20.0\n")
        self.assertIn("## How it was verified", result["outputs"]["pr_body"])

    def test_scanner_not_installed_is_needs_human_with_a_clear_reason(self):
        self.without_scanners()
        result, _ = self.run_case("sec-fix", "sca-good")
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("rescan_check", result["summary"])
        self.assertIn("is not installed", " ".join(c["detail"] for c in result["checks"]))

    def test_scanner_not_installed_but_optional_passes(self):
        self.without_scanners()
        os.environ["FACTORY_RESCAN_OPTIONAL"] = "1"
        result, _ = self.run_case("sec-fix", "sca-good")
        self.assertEqual(result["status"], "success", json.dumps(result))

    def test_fix_that_leaves_the_dependency_vulnerable_fails(self):
        self.scanners_for_requests()
        files = self.tmp / "nofix"
        write(files, "NOTES.md", "nothing fixed\n")
        result, _ = self.run_case("sec-fix", "sca-good", files=files)
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("still reports", " ".join(c["detail"] for c in result["checks"]))

    def test_agent_stops_on_a_major_upgrade(self):
        result, _ = self.check_expected("sec-fix", "sca-major")
        self.assertNotIn("next", result)
        self.assertEqual(result["questions"], ["Who plans the lodash 3 to 4 migration?"])

    def test_major_upgrade_with_a_success_result_is_stopped_by_the_check(self):
        self.scanners_for_requests()
        data = case_input("sec-fix", "sca-good")
        data["finding"]["fixed_version"] = "3.0.0"
        result, _ = self.run_case("sec-fix", "sca-good", input_data=data)
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("major upgrade needs a spec", " ".join(c["detail"] for c in result["checks"]))

    def test_secret_removed_and_pr_body_tells_the_owner_to_rotate(self):
        self.with_scanners(fake_scan_file="config.py", fake_scan_needle="EXAMPLE-NOT-A-REAL-KEY",
                           fake_scan_hit=sarif_hit("generic-api-key", "config.py", 2), fake_scan_clean=SARIF_CLEAN)
        result, workspace = self.check_expected("sec-fix", "secret-good")
        self.assertIn("## Rotate this secret", result["outputs"]["pr_body"])
        self.assertNotIn("EXAMPLE-NOT-A-REAL-KEY", json.dumps(result))
        self.assertNotIn("EXAMPLE-NOT-A-REAL-KEY", (workspace / "config.py").read_text())


    def test_pentest_poc_test_fails_before_and_passes_after(self):
        self.without_scanners()  # a pen-test finding has no scanner: rescan_check skips and poc_check is the proof
        result, workspace = self.check_expected("sec-fix", "pentest-good")
        self.assertEqual(result["next"], "code-review")
        self.assertIn("PermissionError", (workspace / "app.py").read_text())
        proofs = {c["name"]: c.get("summary") or c["detail"] for c in result["checks"]}
        self.assertIn("fails without the fix", proofs["poc_check"])
        self.assertIn("no local scanner, rescan skipped", proofs["rescan_check"])

    def test_pentest_test_that_passes_without_the_fix_is_refused(self):
        self.without_scanners()
        self.check_expected("sec-fix", "pentest-weak-test")


class PocCheckTests(TmpTestCase):
    """poc_check on its own: a git repo with the vulnerable app, then the fix and a test written by hand."""

    FIXED = (BUNDLES / "sec-fix" / "tests" / "pentest-good" / "files" / "app.py").read_text()
    TEST = (BUNDLES / "sec-fix" / "tests" / "pentest-good" / "files" / "test_poc.py").read_text()

    def setUp(self):
        super().setUp()
        self.ws = make_repo(self.tmp / "ws", {"app.py": (BUNDLES / "sec-fix" / "tests" / "pentest-good" / "base" / "app.py").read_text()})
        write(self.ws, "app.py", self.FIXED)
        write(self.ws, "test_poc.py", self.TEST)

    def run_check(self, finding=None, poc_test=None, status="success"):
        finding = finding if finding is not None else dict(case_input("sec-fix", "pentest-good")["finding"])
        outputs = {} if poc_test is None else {"poc_test": poc_test}
        (self.tmp / "result.json").write_text(json.dumps({"status": status, "summary": "s", "outputs": outputs}))
        (self.tmp / "input.json").write_text(json.dumps({"finding": finding}))
        env = {"WORKSPACE": str(self.ws), "RESULT_PATH": str(self.tmp / "result.json"), "INPUT_JSON": str(self.tmp / "input.json")}
        return run_script(POC_CHECK, env, self.ws)

    GOOD = {"test_files": ["test_poc.py"], "command": "python3 -m unittest test_poc"}

    def test_passes_and_leaves_the_fix_in_place(self):
        code, out = self.run_check(poc_test=self.GOOD)
        self.assertEqual(code, 0, out)
        self.assertRegex(out.strip().splitlines()[-1], r"^PROOF: PoC test test_poc\.py for finding 4be1c07a9d3f5826 fails without the fix \(exit 1\) and passes with it")
        self.assertEqual((self.ws / "app.py").read_text(), self.FIXED)

    def test_other_findings_and_unsuccessful_results_are_skipped(self):
        code, out = self.run_check(finding=dict(case_input("sec-fix", "sca-good")["finding"]))
        self.assertEqual(code, 0, out)
        self.assertIn("not a pen-test finding", out)
        code, out = self.run_check(poc_test=self.GOOD, status="needs_human")
        self.assertEqual(code, 0, out)
        self.assertIn("not a success", out)

    def test_missing_test_or_command_fails(self):
        code, out = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("no PoC test", out)
        code, out = self.run_check(poc_test={"test_files": ["test_poc.py"]})
        self.assertEqual(code, 1)
        self.assertIn("command is missing", out)
        code, out = self.run_check(poc_test={"test_files": ["nope.py"], "command": "true"})
        self.assertEqual(code, 1)
        self.assertIn("does not exist", out)

    def test_test_that_fails_with_the_fix_fails(self):
        code, out = self.run_check(poc_test=dict(self.GOOD, command="false"))
        self.assertEqual(code, 1)
        self.assertIn("does not pass with the fix", out)

    def test_only_test_files_changed_fails(self):
        subprocess.run(["git", "-C", str(self.ws), "checkout", "--", "app.py"], check=True, capture_output=True)
        code, out = self.run_check(poc_test=self.GOOD)
        self.assertEqual(code, 1)
        self.assertIn("no fix to check", out)

    def test_test_that_names_the_live_target_fails(self):
        write(self.ws, "test_poc.py", self.TEST + "# GET https://staging.shop.example/api/invoices/1\n")
        code, out = self.run_check(poc_test=self.GOOD)
        self.assertEqual(code, 1)
        self.assertIn("live target", out)
        finding = dict(case_input("sec-fix", "pentest-good")["finding"], target="http://localhost:8000")
        code, out = self.run_check(finding=finding, poc_test=self.GOOD)
        self.assertEqual(code, 0, out)


class HoldoutCheckTests(TmpTestCase):
    def setUp(self):
        super().setUp()
        self.out = self.tmp / "out"
        self.out.mkdir()
        (self.tmp / "input.json").write_text(json.dumps({"app": {"name": "shop"}, "repo": {"name": "acme/shop"}}))
        (self.tmp / "result.json").write_text(json.dumps({"status": "success", "summary": "s"}))
        self.folder = self.out / "holdout" / "shop" / "shop"

    def run_check(self, status="success"):
        (self.tmp / "result.json").write_text(json.dumps({"status": status, "summary": "s"}))
        env = {"OUTPUT_DIR": str(self.out), "RESULT_PATH": str(self.tmp / "result.json"), "INPUT_JSON": str(self.tmp / "input.json")}
        return run_script(HOLDOUT, env, self.tmp)

    def good(self):
        write(self.folder, "run.sh", 'cd "$APP_DIR" && true\n')
        write(self.folder, "test_a.py", "x = 1\n")

    def test_good_folder_passes(self):
        self.good()
        code, out = self.run_check()
        self.assertEqual(code, 0, out)
        self.assertEqual(out.strip().splitlines()[-1], "PROOF: 2 hidden test files in holdout/shop/shop/, run.sh uses APP_DIR and has valid syntax")

    def test_problems(self):
        code, out = self.run_check()
        self.assertEqual((code, "no tests found" in out), (1, True))
        self.good()
        write(self.out / "holdout" / "other", "stray.txt", "x")
        code, out = self.run_check()
        self.assertIn("files outside", out)
        shutil.rmtree(self.out / "holdout" / "other")
        write(self.folder, "run.sh", "echo no app dir\n")
        self.assertIn("does not use APP_DIR", self.run_check()[1])
        write(self.folder, "run.sh", 'if [ "$APP_DIR"\n')
        self.assertIn("syntax error", self.run_check()[1])
        write(self.folder, "run.sh", '   \n')
        self.assertIn("missing or empty", self.run_check()[1])
        self.good()
        os.symlink("/etc/hostname", self.folder / "link")
        self.assertIn("symlinks", self.run_check()[1])

    def test_only_run_sh_and_bad_names_and_skip(self):
        write(self.folder, "run.sh", 'echo "$APP_DIR"\n')
        self.assertIn("only file", self.run_check()[1])
        (self.tmp / "input.json").write_text(json.dumps({"app": {"name": "../x"}, "repo": {"name": "acme/shop"}}))
        self.assertIn("cannot be used as folder names", self.run_check()[1])
        code, out = self.run_check(status="needs_human")
        self.assertEqual(code, 0)


class QaGoldenTests(GoldenBase):
    def test_good_tests_are_written_to_output_dir_and_workspace_is_untouched(self):
        result, workspace = self.check_expected("qa", "good")
        folder = self.tmp / "rt" / "factory-run" / "qa" / "out" / "holdout" / "shop" / "shop"
        self.assertTrue((folder / "run.sh").is_file())
        self.assertTrue((folder / "test_coupons.py").is_file())
        self.assertFalse((workspace / "holdout").exists())
        self.assertIn("## What these tests cover", result["outputs"]["pr_body"])

    def test_missing_run_sh_is_needs_human(self):
        self.check_expected("qa", "no-run-sh")

    def test_a_write_into_the_workspace_is_refused(self):
        files = self.tmp / "files"
        write(files, "stray.py", "x = 1\n")
        result, _ = self.run_case("qa", "good", files=files)
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("stray.py", result["summary"])


if __name__ == "__main__":
    unittest.main()
