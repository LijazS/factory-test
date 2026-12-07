"""Tests for the review bundle: manifest, review_lint check, and golden cases through the runner (fake runtime)."""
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
BUNDLE = ENGINE / "bundles" / "review"
sys.path.insert(0, str(ENGINE / "actions" / "bundle-runner"))
sys.path.insert(0, str(BUNDLE / "checks"))

review_lint = importlib.import_module("review_lint")
runner = importlib.import_module("runner")

RESULT_SCHEMA = json.loads((ENGINE / "schemas" / "result.schema.json").read_text())
CASES = ("approve", "request-changes", "bad-verdict")


def good_result(**outputs):
    base = {"verdict": "comment", "review_body": "Looks fine.", "findings": []}
    base.update(outputs)
    return {"status": "success", "summary": "ok", "outputs": base}


class ManifestTests(unittest.TestCase):
    def setUp(self):
        self.manifest = yaml.safe_load((BUNDLE / "bundle.yml").read_text())

    def test_valid_and_files_exist(self):
        schema = json.loads((ENGINE / "schemas" / "bundle.schema.json").read_text())
        self.assertEqual([e.message for e in Draft7Validator(schema).iter_errors(self.manifest)], [])
        self.assertEqual(self.manifest["name"], "review")
        self.assertTrue((BUNDLE / "README.md").is_file())
        self.assertTrue((BUNDLE / "prompt.md").is_file())
        for rel in self.manifest["tests"]:
            for name in ("input.json", "fake_result.json", "expected.json"):
                self.assertTrue((BUNDLE / rel / name).is_file(), f"{rel}/{name}")
        for check in self.manifest["checks"]:
            self.assertTrue((BUNDLE / "checks" / f"{check}.py").is_file())

    def test_read_only_and_default_runtime(self):
        perms = self.manifest["permissions"]
        self.assertEqual(perms["can_edit"]["deny_paths"], ["**"])
        self.assertEqual(perms["max_files_changed"], 0)
        self.assertEqual(self.manifest["runtime"]["agent"], "claude-code")

    def test_inputs_and_prompt_placeholders(self):
        self.assertEqual(self.manifest["inputs"]["required"], ["repo", "pr", "diff_path", "spec_dir"])
        text = (BUNDLE / "prompt.md").read_text()
        for key in ("repo", "pr", "diff_path", "spec_dir", "work_item"):
            self.assertIn("{{" + key + "}}", text)


class LintTests(unittest.TestCase):
    def test_check_prints_a_proof_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "result.json"
            for result, expected in ((good_result(), "PROOF: review result is valid: verdict "),
                                     (good_result(verdict="request_changes", findings=[]), "PROOF: FAILED, request_changes needs")):
                path.write_text(json.dumps(result))
                proc = subprocess.run([sys.executable, str(BUNDLE / "checks" / "review_lint.py")],
                                      env=dict(os.environ, RESULT_PATH=str(path)), capture_output=True, text=True)
                self.assertTrue(proc.stdout.strip().splitlines()[-1].startswith(expected), proc.stdout)

    def test_good_results_pass(self):
        self.assertEqual(review_lint.problems_for(good_result()), [])
        finding = {"path": "a.py", "line": 3, "severity": "high", "message": "bug"}
        self.assertEqual(review_lint.problems_for(good_result(verdict="request_changes", findings=[finding])), [])
        whole = {"path": "a.py", "line": None, "severity": "low", "message": "note"}
        self.assertEqual(review_lint.problems_for(good_result(findings=[whole])), [])

    def test_bad_verdict_and_body(self):
        problems = " ".join(review_lint.problems_for(good_result(verdict="lgtm", review_body=" ")))
        self.assertIn("verdict", problems)
        self.assertIn("review_body", problems)

    def test_bad_findings(self):
        bad = [{"path": "", "line": 0, "severity": "urgent", "message": ""}, "text"]
        problems = " ".join(review_lint.problems_for(good_result(findings=bad)))
        for word in ("path", "line", "severity", "message", "must be an object"):
            self.assertIn(word, problems)
        self.assertIn("findings must be a list", " ".join(review_lint.problems_for(good_result(findings="x"))))
        self.assertIn("outputs is missing", review_lint.problems_for({"status": "success", "summary": "x"})[0])

    def test_verdict_must_fit_the_findings(self):
        self.assertIn("at least one finding", " ".join(review_lint.problems_for(good_result(verdict="request_changes"))))
        high = {"path": "a.py", "line": 1, "severity": "high", "message": "bug"}
        self.assertIn("approve cannot", " ".join(review_lint.problems_for(good_result(verdict="approve", findings=[high]))))

    def test_booleans_are_not_line_numbers(self):
        finding = {"path": "a.py", "line": True, "severity": "low", "message": "x"}
        self.assertIn("line", " ".join(review_lint.problems_for(good_result(findings=[finding]))))


class GoldenCaseTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)
        self._env = dict(os.environ)
        self.addCleanup(self._restore_env)
        os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
        self.engine = self.tmp / "engine"
        shutil.copytree(BUNDLE, self.engine / "bundles" / "review")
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
        _, result = runner.run_bundle("core/review@1", case / "input.json", self.engine, self.workspace, "", self.tmp / "rt")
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
                    self.assertEqual(result["outputs"]["verdict"], expected["verdict"])
                    self.assertEqual(len(result["outputs"]["findings"]), expected["findings"])
                    self.assertEqual(result["next"], "code-review")
                    self.assertEqual(runner._schema_errors(result, RESULT_SCHEMA), [])
                    self.assertTrue(all(c["passed"] for c in result["checks"]))
                else:
                    self.assertNotIn("next", result)

    def test_any_change_to_the_workspace_fails_the_run(self):
        result = self.run_case("approve", files={"notes.txt": "hello\n"})
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("denied path", result["summary"])
        self.assertIn("notes.txt", result["summary"])


if __name__ == "__main__":
    unittest.main()
