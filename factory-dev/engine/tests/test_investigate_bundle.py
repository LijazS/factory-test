"""Tests for the investigate bundle: manifest, investigate_lint check, and golden cases through the runner (fake runtime)."""
import importlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml
from jsonschema import Draft7Validator

ENGINE = Path(__file__).resolve().parents[1]
BUNDLE = ENGINE / "bundles" / "investigate"
sys.path.insert(0, str(ENGINE / "actions" / "bundle-runner"))
sys.path.insert(0, str(BUNDLE / "checks"))

investigate_lint = importlib.import_module("investigate_lint")
runner = importlib.import_module("runner")

RESULT_SCHEMA = json.loads((ENGINE / "schemas" / "result.schema.json").read_text())
CASES = ("good", "no-runbook-fits", "unknown-runbook", "too-many")
KNOWN = {"restart-api", "rollback-shop", "flush-cache", "scale-up"}


def good_result(**outputs):
    base = {"analysis": "Likely the release.", "evidence": [{"source": "release r1", "detail": "Shipped before the report."}], "runbooks": ["restart-api"]}
    base.update(outputs)
    return {"status": "success", "summary": "ok", "outputs": base}


class ManifestTests(unittest.TestCase):
    def setUp(self):
        self.manifest = yaml.safe_load((BUNDLE / "bundle.yml").read_text())

    def test_valid_and_files_exist(self):
        schema = json.loads((ENGINE / "schemas" / "bundle.schema.json").read_text())
        self.assertEqual([e.message for e in Draft7Validator(schema).iter_errors(self.manifest)], [])
        self.assertEqual(self.manifest["name"], "investigate")
        self.assertTrue((BUNDLE / "README.md").is_file())
        self.assertTrue((BUNDLE / "prompt.md").is_file())
        for rel in self.manifest["tests"]:
            for name in ("input.json", "fake_result.json", "expected.json"):
                self.assertTrue((BUNDLE / rel / name).is_file(), f"{rel}/{name}")
        for check in self.manifest["checks"]:
            self.assertTrue((BUNDLE / "checks" / f"{check}.py").is_file())

    def test_read_only_agent(self):
        perms = self.manifest["permissions"]
        self.assertEqual(perms["can_edit"]["deny_paths"], ["**"])
        self.assertEqual(perms["max_files_changed"], 0)
        self.assertEqual(perms["max_lines_changed"], 0)
        self.assertEqual(self.manifest["runtime"]["agent"], "claude-code")

    def test_inputs_and_prompt_placeholders(self):
        required = self.manifest["inputs"]["required"]
        text = (BUNDLE / "prompt.md").read_text()
        for key in required:
            self.assertIn("{{" + key + "}}", text)
        self.assertIn("never run a runbook", text.lower())


class LintTests(unittest.TestCase):
    def test_good_results_pass(self):
        self.assertEqual(investigate_lint.problems_for(good_result(), KNOWN), [])
        self.assertEqual(investigate_lint.problems_for(good_result(runbooks=[]), KNOWN), [])
        three = good_result(runbooks=["restart-api", "rollback-shop", "flush-cache"])
        self.assertEqual(investigate_lint.problems_for(three, KNOWN), [])

    def test_unknown_names_are_refused(self):
        problems = " ".join(investigate_lint.problems_for(good_result(runbooks=["restart-api", "wipe-db"]), KNOWN))
        self.assertIn("'wipe-db' does not exist in ops.runbooks", problems)
        self.assertNotIn("restart-api", problems)

    def test_no_runbooks_configured_means_none_may_be_suggested(self):
        self.assertIn("does not exist", " ".join(investigate_lint.problems_for(good_result(), set())))
        self.assertEqual(investigate_lint.problems_for(good_result(runbooks=[]), set()), [])

    def test_more_than_three_or_repeated_names_are_refused(self):
        four = good_result(runbooks=["restart-api", "rollback-shop", "flush-cache", "scale-up"])
        self.assertIn("at most 3", " ".join(investigate_lint.problems_for(four, KNOWN)))
        twice = good_result(runbooks=["restart-api", "restart-api"])
        self.assertIn("twice", " ".join(investigate_lint.problems_for(twice, KNOWN)))

    def test_analysis_and_evidence_are_required(self):
        problems = " ".join(investigate_lint.problems_for(good_result(analysis=" ", evidence=[]), KNOWN))
        self.assertIn("analysis", problems)
        self.assertIn("evidence", problems)
        bad = good_result(evidence=[{"source": "", "detail": "x"}, "text"])
        problems = " ".join(investigate_lint.problems_for(bad, KNOWN))
        self.assertIn("evidence[0].source", problems)
        self.assertIn("evidence[1] must be an object", problems)
        self.assertIn("outputs is missing", investigate_lint.problems_for({"status": "success", "summary": "x"}, KNOWN)[0])
        self.assertIn("list of runbook names", " ".join(investigate_lint.problems_for(good_result(runbooks="restart-api"), KNOWN)))

    def test_check_script_reads_names_from_the_input_and_prints_a_proof_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            result, inp = Path(tmp) / "result.json", Path(tmp) / "input.json"
            inp.write_text(json.dumps({"runbooks": [{"name": "restart-api"}]}))
            for body, expected in ((good_result(), "PROOF: analysis has 1 evidence entries and 1 suggested runbook(s)"),
                                   (good_result(runbooks=["wipe-db"]), "PROOF: FAILED, runbook 'wipe-db' does not exist")):
                result.write_text(json.dumps(body))
                proc = subprocess.run([sys.executable, str(BUNDLE / "checks" / "investigate_lint.py")],
                                      env=dict(os.environ, RESULT_PATH=str(result), INPUT_JSON=str(inp)), capture_output=True, text=True)
                self.assertTrue(proc.stdout.strip().splitlines()[-1].startswith(expected), proc.stdout)
                self.assertEqual(proc.returncode, 0 if "FAILED" not in expected else 1)
            result.write_text(json.dumps({"status": "needs_human", "summary": "x"}))
            proc = subprocess.run([sys.executable, str(BUNDLE / "checks" / "investigate_lint.py")],
                                  env=dict(os.environ, RESULT_PATH=str(result), INPUT_JSON=str(inp)), capture_output=True, text=True)
            self.assertEqual(proc.returncode, 0)


class GoldenCaseTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)
        self._env = dict(os.environ)
        self.addCleanup(self._restore_env)
        os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
        self.engine = self.tmp / "engine"
        shutil.copytree(BUNDLE, self.engine / "bundles" / "investigate", ignore=shutil.ignore_patterns("__pycache__", "node_modules"))
        os.symlink(ENGINE / "runtime", self.engine / "runtime")
        self.workspace = self.tmp / "workspace"
        self.workspace.mkdir()
        for args in (("init", "-q"), ("config", "user.email", "t@example.com"), ("config", "user.name", "t")):
            subprocess.run(["git", "-C", str(self.workspace), *args], check=True, capture_output=True)
        (self.workspace / "app.py").write_text("x = 1\n")
        subprocess.run(["git", "-C", str(self.workspace), "add", "-A"], check=True, capture_output=True)
        subprocess.run(["git", "-C", str(self.workspace), "commit", "-q", "-m", "init"], check=True, capture_output=True)

    def _restore_env(self):
        os.environ.clear()
        os.environ.update(self._env)

    def run_case(self, name, files=None):
        case = BUNDLE / "tests" / name
        os.environ["FACTORY_FAKE_RESULT"] = str(case / "fake_result.json")
        os.environ.pop("FACTORY_FAKE_FILES", None)
        if files:
            folder = self.tmp / "fake_files"
            for rel, text in files.items():
                (folder / rel).parent.mkdir(parents=True, exist_ok=True)
                (folder / rel).write_text(text)
            os.environ["FACTORY_FAKE_FILES"] = str(folder)
        _, result = runner.run_bundle("core/investigate@1", case / "input.json", self.engine, self.workspace, "", self.tmp / "rt")
        return result

    def test_golden_cases(self):
        for name in CASES:
            with self.subTest(case=name):
                expected = json.loads((BUNDLE / "tests" / name / "expected.json").read_text())
                result = self.run_case(name)
                self.assertEqual(result["status"], expected["status"], result["summary"])
                for text in expected.get("summary_contains", []):
                    self.assertIn(text, result["summary"])
                for text in expected.get("check_detail_contains", []):
                    self.assertIn(text, " ".join(c["detail"] for c in result.get("checks", [])))
                if expected["status"] == "success":
                    self.assertEqual(result["outputs"]["runbooks"], expected["runbooks"])
                    self.assertEqual(len(result["outputs"]["evidence"]), expected["evidence"])
                    self.assertEqual(runner._schema_errors(result, RESULT_SCHEMA), [])
                    self.assertTrue(all(c["passed"] for c in result["checks"]))
                    self.assertTrue(result["checks"][0]["summary"].startswith("analysis has"))

    def test_the_agent_cannot_edit_anything(self):
        result = self.run_case("good", files={"notes.txt": "hello\n"})
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("denied path", result["summary"])


if __name__ == "__main__":
    unittest.main()
