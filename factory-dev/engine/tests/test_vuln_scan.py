"""Tests for the vuln-scan bundle: normalise, fingerprints, redaction, grouping, failures, helpers.

Sync decisions (new, known, fixed) are unit-tested in vuln_scan_sync.test.js; the last test here runs them
on real main.py output. Fixtures live in bundles/vuln-scan/tests/fixtures. The fake secret in the gitleaks
fixture is split so this file does not hold it twice.
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

import yaml

ENGINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUNDLE = os.path.join(ENGINE, "bundles", "vuln-scan")
FIXTURES = os.path.join(BUNDLE, "tests", "fixtures")
sys.path.insert(0, BUNDLE)
import import_alerts
import install_tools
import main as scan

LEAK = "LEAKED-" "VALUE-0123456789"
REPO = "acme/web"
NOW = "2026-12-07T12:00:00Z"


def load(name):
    with open(os.path.join(FIXTURES, name), encoding="utf-8") as handle:
        return json.load(handle)


def collect(names=None, extra=None):
    """collect() over a temp copy of the chosen fixtures; returns (findings, tools_ok, failures)."""
    with tempfile.TemporaryDirectory() as tmp:
        for name in names if names is not None else sorted(os.listdir(FIXTURES)):
            shutil.copy(os.path.join(FIXTURES, name), tmp)
        for name, text in (extra or {}).items():
            with open(os.path.join(tmp, name), "w", encoding="utf-8") as handle:
                handle.write(text)
        return scan.collect(tmp, REPO, NOW)


def by_tool(findings, tool):
    return [f for f in findings if f["tool"] == tool]


def run_main(sarif_dir, out_dir, now=NOW):
    inp = os.path.join(out_dir, "input.json")
    with open(inp, "w", encoding="utf-8") as handle:
        json.dump({"repo": REPO, "sarif_dir": sarif_dir, "now": now}, handle)
    out = os.path.join(out_dir, "out")
    env = dict(os.environ, INPUT_JSON=inp, OUTPUT_DIR=out)
    subprocess.run([sys.executable, os.path.join(BUNDLE, "main.py")], env=env, check=True, capture_output=True)
    return out


class SeverityTests(unittest.TestCase):
    def test_sarif_levels(self):
        findings, _, _ = collect(["semgrep.sarif"])
        sev = {f["rule_id"].rsplit(".", 1)[-1]: f["severity"] for f in findings}
        self.assertEqual(sev, {"dangerous-system-call": "high", "open-never-closed": "medium"})

    def test_security_severity_and_tags_raise_the_level(self):
        findings, _, _ = collect(["trivy.sarif"])
        self.assertEqual({f["rule_id"]: f["severity"] for f in findings}, {"AVD-AWS-0107": "critical", "CVE-2021-44228": "critical"})

    def test_never_downgrades(self):
        # level "note" with a critical security-severity stays critical; level "error" with a low score stays high.
        doc = {"runs": [{"tool": {"driver": {"rules": [
            {"id": "a", "properties": {"security-severity": "9.8"}},
            {"id": "b", "properties": {"security-severity": "2.0"}}]}},
            "results": [{"ruleId": "a", "level": "note", "message": {"text": "x"}},
                        {"ruleId": "b", "level": "error", "message": {"text": "y"}}]}]}
        got = {f["rule_id"]: f["severity"] for f in scan.sarif_findings(doc, "semgrep", REPO, NOW)}
        self.assertEqual(got, {"a": "critical", "b": "high"})

    def test_helpers(self):
        self.assertEqual(scan.from_score("7.0"), "high")
        self.assertEqual(scan.from_score("3.9"), "low")
        self.assertIsNone(scan.from_score("0"))
        self.assertEqual(scan.from_word("MODERATE"), "medium")
        self.assertEqual(scan.top(None, "low", "high", "medium"), "high")

    def test_osv_group_score_gives_severity(self):
        findings, _, _ = collect(["osv-scanner.json"])
        self.assertEqual({f["rule_id"]: f["severity"] for f in findings},
                         {"GHSA-35jh-r3h4-6jhm": "high", "GHSA-29mw-wpgm-hmr9": "medium"})


class NormaliseTests(unittest.TestCase):
    def test_semgrep_shape(self):
        findings, ok, failed = collect(["semgrep.sarif"])
        self.assertEqual((ok, failed), (["semgrep"], {}))
        top = findings[0]
        self.assertEqual((top["tool"], top["repo"], top["path"], top["line"]), ("semgrep", REPO, "app/run.py", 10))
        self.assertEqual(top["title"], "Dangerous system call with user input")
        self.assertEqual(top["first_seen"], NOW)
        self.assertEqual(top["last_seen"], NOW)
        self.assertEqual(len(top["fingerprint"]), 16)
        self.assertEqual(findings[1]["path"], "app/util.py", "leading ./ is removed")

    def test_trivy_sca_and_config(self):
        findings, _, _ = collect(["trivy.sarif"])
        sca = [f for f in findings if f["package"]][0]
        self.assertEqual((sca["package"], sca["installed_version"], sca["fixed_version"], sca["cve"]),
                         ("log4j-core", "2.14.1", "2.15.0", "CVE-2021-44228"))
        self.assertEqual(sca["group"], f"{REPO}|log4j-core")
        config = [f for f in findings if not f["package"]][0]
        self.assertEqual(config["group"], config["fingerprint"])

    def test_osv_fields(self):
        findings, _, _ = collect(["osv-scanner.json"])
        for f in findings:
            self.assertEqual((f["package"], f["installed_version"], f["fixed_version"], f["path"]),
                             ("lodash", "4.17.20", "4.17.21", "package-lock.json"))
        self.assertEqual(sorted(f["cve"] for f in findings), ["CVE-2020-28500", "CVE-2021-23337"])

    def test_imported_alerts(self):
        findings, ok, _ = collect(["alerts.json"])
        self.assertEqual(ok, ["code-scanning", "dependabot"])
        cs = by_tool(findings, "code-scanning")[0]
        self.assertEqual((cs["severity"], cs["path"], cs["line"], cs["rule_id"]), ("critical", "src/db.js", 42, "js/sql-injection"))
        dep = by_tool(findings, "dependabot")[0]
        self.assertEqual((dep["severity"], dep["package"], dep["fixed_version"], dep["cve"]), ("high", "lodash", "4.17.21", "CVE-2021-23337"))

    def test_skipped_alert_source_is_not_ok(self):
        findings, ok, _ = collect([], {"alerts.json": json.dumps({"dependabot": None, "code_scanning": []})})
        self.assertEqual((findings, ok), ([], ["code-scanning"]))

    def test_same_fingerprint_is_merged_with_the_higher_severity(self):
        doc = {"runs": [{"tool": {"driver": {}}, "results": [
            {"ruleId": "r", "level": "note", "message": {"text": "m"}, "locations": [{"physicalLocation": {"artifactLocation": {"uri": "a.py"}, "region": {"startLine": 1}}}]},
            {"ruleId": "r", "level": "error", "message": {"text": "m"}, "locations": [{"physicalLocation": {"artifactLocation": {"uri": "a.py"}, "region": {"startLine": 1}}}]}]}]}
        merged = scan.merge(scan.sarif_findings(doc, "semgrep", REPO, NOW))
        self.assertEqual([f["severity"] for f in merged], ["high"])


class FingerprintTests(unittest.TestCase):
    def test_rule_is_sha256_of_the_pieces(self):
        want = hashlib.sha256(b"semgrep|r1|acme/web|a.py|L7").hexdigest()[:16]
        self.assertEqual(scan.fingerprint("semgrep", "r1", REPO, "a.py", "L7"), want)
        sca = hashlib.sha256(b"osv-scanner|GHSA-1|acme/web|lodash@4.17.20").hexdigest()[:16]
        self.assertEqual(scan.fingerprint("osv-scanner", "GHSA-1", REPO, "package-lock.json", "L1", "lodash", "4.17.20"), sca)

    def test_stable_across_runs_and_times(self):
        first = [f["fingerprint"] for f in collect()[0]]
        with tempfile.TemporaryDirectory() as tmp:
            for name in os.listdir(FIXTURES):
                shutil.copy(os.path.join(FIXTURES, name), tmp)
            later = [f["fingerprint"] for f in scan.collect(tmp, REPO, "2027-01-01T00:00:00Z")[0]]
        self.assertEqual(first, later)

    def test_code_moving_keeps_a_snippet_finding_and_changes_a_line_only_one(self):
        def one(line, snippet):
            region = {"startLine": line}
            if snippet:
                region["snippet"] = {"text": snippet}
            doc = {"runs": [{"tool": {"driver": {}}, "results": [
                {"ruleId": "r", "level": "error", "message": {"text": "m"},
                 "locations": [{"physicalLocation": {"artifactLocation": {"uri": "a.py"}, "region": region}}]}]}]}
            return scan.sarif_findings(doc, "semgrep", REPO, NOW)[0]["fingerprint"]
        self.assertEqual(one(10, "  os.system(cmd)"), one(30, "os.system(cmd)"))
        self.assertNotEqual(one(10, None), one(30, None))

    def test_sca_ignores_the_manifest_path(self):
        a = scan.fingerprint("osv-scanner", "G", REPO, "a/package-lock.json", "L1", "lodash", "1.0.0")
        b = scan.fingerprint("osv-scanner", "G", REPO, "b/yarn.lock", "L9", "lodash", "1.0.0")
        self.assertEqual(a, b)
        self.assertNotEqual(a, scan.fingerprint("osv-scanner", "G", REPO, "", "", "lodash", "1.0.1"))

    def test_repo_is_part_of_the_fingerprint(self):
        self.assertNotEqual(scan.fingerprint("semgrep", "r", "a/x", "p", "L1"), scan.fingerprint("semgrep", "r", "a/y", "p", "L1"))

    def test_paths_are_normalised(self):
        self.assertEqual(scan.norm_path("./src\\a.py"), "src/a.py")
        self.assertEqual(scan.norm_path("file:///work/repo/src/a.py", "/work/repo"), "src/a.py")


class RedactionTests(unittest.TestCase):
    def test_gitleaks_secret_is_not_stored_anywhere(self):
        findings, _, _ = collect(["gitleaks.sarif"])
        leak = findings[0]
        self.assertEqual((leak["tool"], leak["severity"], leak["path"], leak["line"]), ("gitleaks", "high", "config/settings.py", 3))
        self.assertNotIn(LEAK, json.dumps(findings))
        self.assertIn("Rotate", leak["message"])

    def test_gitleaks_fingerprint_does_not_depend_on_the_secret(self):
        doc = load("gitleaks.sarif")
        before = scan.sarif_findings(doc, "gitleaks", REPO, NOW)[0]["fingerprint"]
        region = doc["runs"][0]["results"][0]["locations"][0]["physicalLocation"]["region"]
        region["snippet"]["text"] = "something else entirely"
        self.assertEqual(before, scan.sarif_findings(doc, "gitleaks", REPO, NOW)[0]["fingerprint"])

    def test_no_output_file_contains_the_secret(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = run_main(FIXTURES, tmp)
            for name in ("result.json", "scan.json", "merged.sarif"):
                with open(os.path.join(out, name), encoding="utf-8") as handle:
                    self.assertNotIn(LEAK, handle.read(), name)


class SecretSeverityTests(unittest.TestCase):
    def test_gitleaks_without_a_level_is_still_high(self):
        doc = load("gitleaks.sarif")
        for run in doc["runs"]:
            for res in run["results"]:
                res.pop("level", None)
            for rule in run["tool"]["driver"].get("rules", []):
                rule.pop("defaultConfiguration", None)
        found = scan.sarif_findings(doc, "gitleaks", REPO, NOW)
        self.assertTrue(found)
        self.assertEqual({f["severity"] for f in found}, {"high"})

    def test_gitleaks_never_lowered_and_other_tools_unchanged(self):
        doc = {"runs": [{"tool": {"driver": {"rules": []}}, "results": [{"ruleId": "r", "level": "note", "message": {"text": "x"}}]}]}
        self.assertEqual(scan.sarif_findings(doc, "gitleaks", REPO, NOW)[0]["severity"], "high")
        self.assertEqual(scan.sarif_findings(doc, "semgrep", REPO, NOW)[0]["severity"], "low")


class ExcludeTests(unittest.TestCase):
    def finding(self, path):
        return scan.make_finding(tool="semgrep", rule_id="r", severity="high", title="t", repo=REPO, now=NOW, path=path, line=1)

    def kept(self, paths, patterns):
        return [f["path"] for f in scan.apply_excludes([self.finding(p) for p in paths], patterns)]

    def test_glob_rules(self):
        pats = ["**/tests/fixtures/**", "engine/bundles/*/tests/**", "a?.py"]
        self.assertEqual(self.kept(["tests/fixtures/x.txt", "pkg/tests/fixtures/deep/x.txt", "src/app.py", "tests/real.py",
                                    "engine/bundles/spec/tests/a/b.json", "engine/bundles/spec/x/tests/b", "ab.py", "abc.py"], pats),
                         ["src/app.py", "tests/real.py", "engine/bundles/spec/x/tests/b", "abc.py"])

    def test_no_path_is_never_dropped(self):
        self.assertEqual(len(scan.apply_excludes([self.finding("")], ["**"])), 1)

    def test_defaults_config_and_ignore_file(self):
        self.assertEqual(scan.exclude_patterns(None), scan.DEFAULT_EXCLUDES)
        cfg = {"bundles": {"vuln-scan": {"use": "core/vuln-scan@1", "exclude_paths": ["vendor/**"]}}}
        self.assertEqual(scan.exclude_patterns(cfg), ["vendor/**"])
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, ".factory"))
            with open(os.path.join(root, ".factory", "scan-ignore"), "w", encoding="utf-8") as handle:
                handle.write("# comment\n\nengine/tests/**\n  docs/**  \n")
            self.assertEqual(scan.read_ignore_file(root), ["engine/tests/**", "docs/**"])
            self.assertEqual(scan.exclude_patterns(None, root), scan.DEFAULT_EXCLUDES + ["engine/tests/**", "docs/**"])
        self.assertEqual(scan.read_ignore_file("/no/such/dir"), [])

    def test_main_drops_ignored_findings(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = os.path.join(tmp, "repo")
            os.makedirs(os.path.join(root, ".factory"))
            with open(os.path.join(root, ".factory", "scan-ignore"), "w", encoding="utf-8") as handle:
                handle.write("config/**\n")
            sarif = os.path.join(tmp, "sarif")
            os.makedirs(sarif)
            shutil.copy(os.path.join(FIXTURES, "gitleaks.sarif"), sarif)  # one finding in config/settings.py
            inp = os.path.join(tmp, "input.json")
            with open(inp, "w", encoding="utf-8") as handle:
                json.dump({"repo": REPO, "sarif_dir": sarif, "root": root, "now": NOW}, handle)
            out = os.path.join(tmp, "out")
            env = dict(os.environ, INPUT_JSON=inp, OUTPUT_DIR=out)
            subprocess.run([sys.executable, os.path.join(BUNDLE, "main.py")], env=env, check=True, capture_output=True)
            with open(os.path.join(out, "result.json"), encoding="utf-8") as handle:
                self.assertEqual(json.load(handle)["outputs"]["findings"], [])


class GroupingTests(unittest.TestCase):
    def test_sca_findings_of_one_package_share_a_group_across_tools(self):
        findings, _, _ = collect(["osv-scanner.json", "alerts.json"])
        lodash = [f for f in findings if f["package"] == "lodash"]
        self.assertEqual(len(lodash), 3)  # two osv advisories plus the Dependabot alert
        self.assertEqual({f["group"] for f in lodash}, {f"{REPO}|lodash"})

    def test_other_findings_are_their_own_group(self):
        findings, _, _ = collect(["semgrep.sarif"])
        self.assertEqual([f["group"] for f in findings], [f["fingerprint"] for f in findings])


class ResultTests(unittest.TestCase):
    def test_result_validates_and_lists_findings(self):
        from jsonschema import Draft7Validator
        with open(os.path.join(ENGINE, "schemas", "result.schema.json"), encoding="utf-8") as handle:
            validator = Draft7Validator(json.load(handle))
        with tempfile.TemporaryDirectory() as tmp:
            out = run_main(FIXTURES, tmp)
            with open(os.path.join(out, "result.json"), encoding="utf-8") as handle:
                result = json.load(handle)
            with open(os.path.join(out, "merged.sarif"), encoding="utf-8") as handle:
                merged = json.load(handle)
        self.assertEqual([e.message for e in validator.iter_errors(result)], [])
        self.assertEqual(result["status"], "success")
        self.assertEqual(len(result["outputs"]["findings"]), len(result["findings"]))
        self.assertEqual(result["outputs"]["sarif_path"].rsplit(os.sep, 1)[-1], "merged.sarif")
        self.assertEqual(sorted(r["tool"]["driver"]["name"] for r in merged["runs"]),
                         ["code-scanning", "dependabot", "gitleaks", "osv-scanner", "semgrep", "trivy"])
        self.assertEqual(result["findings"][0]["severity"], "critical", "most severe first")

    def test_failed_tool_is_recorded_and_not_ok(self):
        findings, ok, failed = collect(["semgrep.sarif"], {"osv-scanner.failed": "exit 127\n", "osv-scanner.json": "{}"})
        self.assertEqual(ok, ["semgrep"])
        self.assertEqual(failed, {"osv-scanner": "exit 127"})
        self.assertEqual(len(findings), 2)

    def test_unreadable_output_counts_as_failed(self):
        _, ok, failed = collect([], {"gitleaks.sarif": "not json"})
        self.assertEqual(ok, [])
        self.assertIn("gitleaks", failed)

    def test_no_usable_tool_needs_a_human(self):
        with tempfile.TemporaryDirectory() as tmp:
            empty = os.path.join(tmp, "sarif")
            os.makedirs(empty)
            with open(os.path.join(empty, "semgrep.failed"), "w", encoding="utf-8") as handle:
                handle.write("exit 2")
            out = run_main(empty, tmp)
            with open(os.path.join(out, "result.json"), encoding="utf-8") as handle:
                result = json.load(handle)
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("semgrep (exit 2)", result["summary"])


class HelperTests(unittest.TestCase):
    def test_bundle_manifest(self):
        from jsonschema import Draft7Validator
        with open(os.path.join(BUNDLE, "bundle.yml"), encoding="utf-8") as handle:
            manifest = yaml.safe_load(handle)
        with open(os.path.join(ENGINE, "schemas", "bundle.schema.json"), encoding="utf-8") as handle:
            validator = Draft7Validator(json.load(handle))
        self.assertEqual([e.message for e in validator.iter_errors(manifest)], [])
        self.assertEqual((manifest["name"], manifest["stage"], manifest["runtime"]["agent"]), ("vuln-scan", "verify", "script"))
        for rel in manifest["tests"] + ["README.md", "main.py"]:
            self.assertTrue(os.path.exists(os.path.join(BUNDLE, rel)), rel)

    def test_tools_are_pinned(self):
        with open(os.path.join(BUNDLE, "tools.json"), encoding="utf-8") as handle:
            tools = json.load(handle)
        self.assertEqual({"semgrep", "osv-scanner", "gitleaks", "trivy"}, {k for k in tools if not k.startswith("_")})
        for name, spec in tools.items():
            if name.startswith("_"):
                continue
            self.assertRegex(spec["version"], r"^\d+\.\d+\.\d+$", name)
            if "pip" not in spec:
                self.assertIn("{version}", spec["url"])
                self.assertTrue(spec["url"].startswith("https://"))
                self.assertTrue(spec["checksums"].startswith("https://"))
                self.assertTrue(spec["binary"])

    def test_install_helpers(self):
        self.assertEqual(install_tools.render("v{version}/x_{version}.tgz", "1.2.3"), "v1.2.3/x_1.2.3.tgz")
        sums = "ABC123  tool.tar.gz\ndef456 *other.bin\n"
        self.assertEqual(install_tools.checksum_for(sums, "tool.tar.gz"), "abc123")
        self.assertEqual(install_tools.checksum_for(sums, "other.bin"), "def456")
        self.assertIsNone(install_tools.checksum_for(sums, "missing"))

    def test_import_alerts_tolerates_403_and_404(self):
        calls = []

        def get(url, token):
            calls.append(url)
            if "dependabot" in url:
                return 403, None
            if "code-scanning" in url:
                return 200, [{"number": 1}]
            return 404, None
        logs = []
        got = import_alerts.import_alerts(REPO, "t", "https://api.test", get, logs.append)
        self.assertEqual(got, {"dependabot": None, "code_scanning": [{"number": 1}]})
        self.assertEqual(len(calls), 2)
        self.assertTrue(any("skipped (HTTP 403)" in line for line in logs))
        self.assertEqual(import_alerts.import_alerts(REPO, "t", "https://api.test", lambda u, t: (404, None), logs.append),
                         {"dependabot": None, "code_scanning": None})

    def test_import_alerts_pages(self):
        pages = {1: [{}] * 100, 2: [{}] * 3}
        got = import_alerts.import_alerts(REPO, "t", "https://api.test",
                                          lambda u, t: (200, pages[int(u.rsplit("page=", 1)[1])]) if "dependabot" in u else (404, None),
                                          lambda m: None)
        self.assertEqual(len(got["dependabot"]), 103)


class SyncOnRealOutputTests(unittest.TestCase):  # needs node, like check.sh
    """new -> known -> fixed, using planSync on scan.json files that main.py wrote."""

    def test_new_known_fixed(self):
        script = r"""
const fs = require('fs');
const { planSync } = require(process.argv[1]);
const scan = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const [, , , full, fewer, later] = process.argv;
const run1 = planSync({ index: { findings: {} }, scan: scan(full), now: 't1', minSev: 'high' });
const run2 = planSync({ index: run1.index, scan: scan(full), now: 't2', minSev: 'high' });
const run3 = planSync({ index: run2.index, scan: scan(fewer), now: 't3', minSev: 'high' });
console.log(JSON.stringify([run1.stats, run2.stats, run3.stats, run1.actions.map((a) => a.type)]));
"""
        with tempfile.TemporaryDirectory() as tmp:
            full_dir = os.path.join(tmp, "full")
            fewer_dir = os.path.join(tmp, "fewer")
            os.makedirs(full_dir)
            os.makedirs(fewer_dir)
            for name in os.listdir(FIXTURES):
                shutil.copy(os.path.join(FIXTURES, name), full_dir)
                if name != "gitleaks.sarif":
                    shutil.copy(os.path.join(FIXTURES, name), fewer_dir)
            with open(os.path.join(fewer_dir, "gitleaks.sarif"), "w", encoding="utf-8") as handle:
                json.dump({"version": "2.1.0", "runs": [{"tool": {"driver": {"name": "gitleaks"}}, "results": []}]}, handle)
            paths = []
            for d in (full_dir, fewer_dir):
                work = os.path.join(tmp, os.path.basename(d) + "-work")
                os.makedirs(work)
                paths.append(os.path.join(run_main(d, work), "scan.json"))
            proc = subprocess.run(["node", "-e", script, os.path.join(BUNDLE, "sync.js"), "x", paths[0], paths[1]],
                                  capture_output=True, text=True, check=True)
        run1, run2, run3, kinds = json.loads(proc.stdout)
        total = run1["new"]
        self.assertGreater(total, 5)
        self.assertEqual((run2["new"], run2["known"], run2["fixed"]), (0, total, 0))
        self.assertEqual((run3["new"], run3["fixed"]), (0, 1), "the secret is gone: exactly one finding is fixed")
        self.assertIn("open", kinds)


if __name__ == "__main__":
    unittest.main()
