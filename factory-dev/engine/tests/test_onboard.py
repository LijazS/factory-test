"""Tests for the onboard bundle: checks, status rules, secret redaction, result.json and the workflow wiring."""
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

import yaml

ENGINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT = os.path.dirname(os.path.dirname(ENGINE))
BUNDLE = os.path.join(ENGINE, "bundles", "onboard")
FIXTURES = os.path.join(ENGINE, "bundles", "vuln-scan", "tests", "fixtures")
LEAK = "LEAKED-" "VALUE-0123456789"
NOW = "2026-12-07T12:00:00Z"

spec = importlib.util.spec_from_file_location("onboard_main", os.path.join(BUNDLE, "main.py"))
onboard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(onboard)


def load_yaml(path):
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    return yaml.safe_load(text), text


def good_facts(**over):
    facts = {
        "repo": "acme/web", "app": "shop", "default_branch": "main",
        "stack": {"stack": "node", "build": "npm ci", "test": "npm test", "lint": ""},
        "runs": {"readable": True, "success": 19, "failure": 1, "latest": "success"},
        "protection": {"readable": True, "protected": True},
        "codeowners": {"found": True, "path": ".github/CODEOWNERS"},
    }
    facts.update(over)
    return facts


def run_main(facts, sarif_files=None, failed=None, version="1.0.0"):
    """Runs main.py in a temp dir. sarif_files: fixture names copied in; failed: text for gitleaks.failed."""
    with tempfile.TemporaryDirectory() as tmp:
        sarif = os.path.join(tmp, "sarif")
        os.makedirs(sarif)
        for name in sarif_files or []:
            shutil.copy(os.path.join(FIXTURES, name), os.path.join(sarif, name))
        if failed:
            with open(os.path.join(sarif, "gitleaks.failed"), "w", encoding="utf-8") as handle:
                handle.write(failed)
        facts_path = os.path.join(tmp, "facts.json")
        with open(facts_path, "w", encoding="utf-8") as handle:
            json.dump(facts, handle)
        inp = os.path.join(tmp, "input.json")
        with open(inp, "w", encoding="utf-8") as handle:
            json.dump({"repo": "acme/web", "app": "shop", "facts_path": facts_path, "sarif_dir": sarif, "now": NOW, "run_url": "https://x/run/1"}, handle)
        out = os.path.join(tmp, "out")
        env = dict(os.environ, INPUT_JSON=inp, OUTPUT_DIR=out)
        subprocess.run([sys.executable, os.path.join(BUNDLE, "main.py")], env=env, check=True, capture_output=True)
        texts = {}
        for name in ("result.json", "onboarding.json", "summary.md"):
            with open(os.path.join(out, name), encoding="utf-8") as handle:
                texts[name] = handle.read()
        return json.loads(texts["result.json"]), json.loads(texts["onboarding.json"]), texts


def status_of(report, cid):
    return next(c["status"] for c in report["checks"] if c["id"] == cid)


class OnboardChecksTest(unittest.TestCase):
    def test_no_scan_output_is_unknown(self):
        result, report, _ = run_main(good_facts(), failed=None, sarif_files=[])
        # no gitleaks output at all: the scan did not complete, so the repo is not simply "ready"
        self.assertEqual(status_of(report, "secrets"), "unknown")
        self.assertEqual(report["status"], "attention")
        self.assertEqual(result["status"], "success")

    def test_ready_with_a_clean_gitleaks_run(self):
        empty = {"version": "2.1.0", "runs": [{"tool": {"driver": {"name": "gitleaks"}}, "results": []}]}
        with tempfile.TemporaryDirectory() as tmp:
            sarif = os.path.join(tmp, "s")
            os.makedirs(sarif)
            with open(os.path.join(sarif, "gitleaks.sarif"), "w", encoding="utf-8") as handle:
                json.dump(empty, handle)
            scan = onboard.load_vuln_scan()
            findings, tools_ok, failures = scan.collect(sarif, "acme/web", NOW)
        report = onboard.build_report("acme/web", "shop", good_facts(), findings, tools_ok, failures, NOW)
        self.assertEqual(report["status"], "ready")
        self.assertTrue(all(c["status"] == "ok" for c in report["checks"]))

    def test_leaked_secret_blocks_and_the_value_is_never_stored(self):
        result, report, texts = run_main(good_facts(), sarif_files=["gitleaks.sarif"])
        self.assertEqual(report["status"], "blocked")
        self.assertEqual(status_of(report, "secrets"), "blocked")
        self.assertEqual(result["status"], "needs_human")
        self.assertEqual(len(result["findings"]), 1)
        self.assertEqual(result["findings"][0]["evidence"]["path"], "config/settings.py")
        self.assertEqual(report["secret_findings"][0]["path"], "config/settings.py")
        self.assertTrue(result["questions"])
        for name, text in texts.items():
            self.assertNotIn(LEAK, text, name)
        self.assertIn("1 possible secret", texts["summary.md"])

    def test_failed_gitleaks_is_unknown_not_clean(self):
        _, report, _ = run_main(good_facts(), failed="exit 2")
        self.assertEqual(status_of(report, "secrets"), "unknown")
        self.assertIn("exit 2", next(c["detail"] for c in report["checks"] if c["id"] == "secrets"))

    def test_other_scanners_in_the_folder_are_ignored(self):
        _, report, _ = run_main(good_facts(), sarif_files=["gitleaks.sarif", "semgrep.sarif", "trivy.sarif", "osv-scanner.json", "alerts.json"])
        self.assertEqual(len(report["secret_findings"]), 1)

    def test_ignore_file_applies_to_the_secrets_check(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = os.path.join(tmp, "repo")
            os.makedirs(os.path.join(root, ".factory"))
            with open(os.path.join(root, ".factory", "scan-ignore"), "w", encoding="utf-8") as handle:
                handle.write("config/**\n")
            sarif = os.path.join(tmp, "sarif")
            os.makedirs(sarif)
            shutil.copy(os.path.join(FIXTURES, "gitleaks.sarif"), sarif)
            facts = os.path.join(tmp, "facts.json")
            with open(facts, "w", encoding="utf-8") as handle:
                json.dump(good_facts(), handle)
            inp = os.path.join(tmp, "input.json")
            with open(inp, "w", encoding="utf-8") as handle:
                json.dump({"repo": "acme/web", "app": "shop", "facts_path": facts, "sarif_dir": sarif, "root": root, "now": NOW}, handle)
            out = os.path.join(tmp, "out")
            env = dict(os.environ, INPUT_JSON=inp, OUTPUT_DIR=out)
            subprocess.run([sys.executable, os.path.join(BUNDLE, "main.py")], env=env, check=True, capture_output=True)
            with open(os.path.join(out, "onboarding.json"), encoding="utf-8") as handle:
                report = json.load(handle)
        self.assertEqual(report["secret_findings"], [])
        self.assertEqual(status_of(report, "secrets"), "ok")

    def test_stack_and_tests(self):
        self.assertEqual(onboard.check_stack(good_facts())["status"], "ok")
        self.assertEqual(onboard.check_stack(good_facts(stack={}))["status"], "warn")
        self.assertEqual(onboard.check_tests(good_facts())["status"], "ok")
        no_tests = good_facts(stack={"stack": "node", "build": "npm ci", "test": "", "lint": ""})
        self.assertEqual(onboard.check_tests(no_tests)["status"], "warn")

    def test_ci_history(self):
        def ci(**runs):
            return onboard.check_ci(good_facts(runs=runs))["status"]
        self.assertEqual(ci(readable=True, success=19, failure=1, latest="success"), "ok")
        self.assertEqual(ci(readable=True, success=19, failure=1, latest="failure"), "warn")
        self.assertEqual(ci(readable=True, success=5, failure=5, latest="success"), "warn")
        self.assertEqual(ci(readable=True, success=0, failure=0, latest=None), "warn")
        self.assertEqual(ci(readable=False), "unknown")
        self.assertEqual(ci(readable=True, success=7, failure=3, latest="success"), "ok", "30 percent failed is still fine")

    def test_protection_and_codeowners(self):
        self.assertEqual(onboard.check_protection(good_facts())["status"], "ok")
        self.assertEqual(onboard.check_protection(good_facts(protection={"readable": True, "protected": False}))["status"], "warn")
        self.assertEqual(onboard.check_protection(good_facts(protection={"readable": False}))["status"], "unknown")
        self.assertEqual(onboard.check_codeowners(good_facts(codeowners={"found": False}))["status"], "warn")

    def test_overall_status(self):
        def of(*statuses):
            return onboard.overall([{"status": s} for s in statuses])
        self.assertEqual(of("ok", "ok"), "ready")
        self.assertEqual(of("ok", "warn"), "attention")
        self.assertEqual(of("ok", "unknown"), "attention")
        self.assertEqual(of("warn", "blocked"), "blocked")

    def test_missing_facts_do_not_crash(self):
        _, report, _ = run_main({}, failed="x")
        self.assertEqual(report["status"], "attention")
        self.assertEqual(len(report["checks"]), 6)

    def test_result_validates_against_the_schema(self):
        from jsonschema import Draft7Validator
        with open(os.path.join(ENGINE, "schemas", "result.schema.json"), encoding="utf-8") as handle:
            validator = Draft7Validator(json.load(handle))
        for sarif in ([], ["gitleaks.sarif"]):
            result, _, _ = run_main(good_facts(), sarif_files=sarif)
            self.assertEqual([e.message for e in validator.iter_errors(result)], [])

    def test_summary_table_escapes_cells(self):
        report = onboard.build_report("acme/web", "shop", good_facts(stack={}), [], ["gitleaks"], {}, NOW)
        report["checks"][0]["detail"] = "a | b"
        self.assertIn("a \\| b", onboard.render_summary(report))


class OnboardManifestTest(unittest.TestCase):
    def test_manifest_matches_the_schema_and_files(self):
        from jsonschema import Draft7Validator
        with open(os.path.join(BUNDLE, "bundle.yml"), encoding="utf-8") as handle:
            manifest = yaml.safe_load(handle)
        with open(os.path.join(ENGINE, "schemas", "bundle.schema.json"), encoding="utf-8") as handle:
            validator = Draft7Validator(json.load(handle))
        self.assertEqual([e.message for e in validator.iter_errors(manifest)], [])
        self.assertEqual(manifest["name"], "onboard")
        self.assertEqual(manifest["runtime"]["agent"], "script")
        for name in ("README.md", "main.py", "onboard.js"):
            self.assertTrue(os.path.exists(os.path.join(BUNDLE, name)), name)

    def test_workflow_and_callers(self):
        doc, text = load_yaml(os.path.join(ROOT, ".github", "workflows", "engine-onboard.yml"))
        self.assertIn("repo", doc[True]["workflow_call"]["inputs"])
        self.assertIn("core/onboard@1", text)
        self.assertIn("gitleaks", text)
        dogfood, _ = load_yaml(os.path.join(ROOT, ".github", "workflows", "factory-onboard.yml"))
        self.assertEqual(dogfood["jobs"]["onboard"]["uses"], "./.github/workflows/engine-onboard.yml")
        template, _ = load_yaml(os.path.join(ROOT, "factory-dev", "template", ".github", "workflows", "factory-onboard.yml"))
        self.assertEqual(template["jobs"]["onboard"]["uses"], "acme/factory-engine/.github/workflows/onboard.yml@v1")
        self.assertIn("repo", template[True]["workflow_dispatch"]["inputs"])


if __name__ == "__main__":
    unittest.main()
