"""Tests for the release bundle (script): manifest, golden cases run through the runner (script runtime)."""
import importlib
import importlib.util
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
BUNDLE = ENGINE / "bundles" / "release"
sys.path.insert(0, str(ENGINE / "actions" / "bundle-runner"))

_spec = importlib.util.spec_from_file_location("release_main", BUNDLE / "main.py")
main = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(main)
runner = importlib.import_module("runner")

RESULT_SCHEMA = json.loads((ENGINE / "schemas" / "result.schema.json").read_text())
CASES = ("two-items", "no-items", "summarise")


def load(path):
    return json.loads(Path(path).read_text())


class ManifestTests(unittest.TestCase):
    def setUp(self):
        self.manifest = yaml.safe_load((BUNDLE / "bundle.yml").read_text())

    def test_valid_and_files_exist(self):
        schema = load(ENGINE / "schemas" / "bundle.schema.json")
        self.assertEqual([e.message for e in Draft7Validator(schema).iter_errors(self.manifest)], [])
        self.assertEqual(self.manifest["name"], "release")
        self.assertEqual(self.manifest["stage"], "release")
        self.assertEqual(self.manifest["runtime"]["agent"], "script")
        self.assertTrue((BUNDLE / "main.py").is_file())
        self.assertTrue((BUNDLE / "README.md").is_file())
        for rel in self.manifest["tests"]:
            for name in ("input.json", "expected.json"):
                self.assertTrue((BUNDLE / rel / name).is_file(), f"{rel}/{name}")

    def test_never_edits_the_workspace(self):
        perms = self.manifest["permissions"]
        self.assertEqual(perms["can_edit"]["deny_paths"], ["**"])
        self.assertEqual(perms["max_files_changed"], 0)
        self.assertEqual(self.manifest["inputs"]["required"], ["app", "version", "items"])


class NotesTests(unittest.TestCase):
    def test_titles_are_flattened_and_links_kept(self):
        item = {"number": 1, "title": "Fix [x]\n<b>bold</b>", "type": "bug", "url": "https://h/1", "prs": ["acme/a#2"], "proof": None}
        line = main.item_line(item)
        self.assertNotIn("<", line)
        self.assertNotIn("\n", line)
        self.assertIn("(x)", line)
        self.assertIn("acme/a#2", line)

    def test_proof_text(self):
        self.assertEqual(main.proof_text({"proof": {"checks_passed": 2, "checks_total": 3}}), "2/3 checks passed")
        self.assertEqual(main.proof_text({"proof": {"checks_passed": 0, "checks_total": 0}}), "no proof recorded")
        self.assertEqual(main.proof_text({}), "no proof recorded")

    def test_unsafe_urls_are_not_linked(self):
        self.assertEqual(main.pr_link({"ref": "a/b#1", "url": "javascript:alert(1)"}), "a/b#1")

    def test_prs_are_listed_once_in_order(self):
        items = [{"prs": [{"ref": "a/b#1"}, "a/b#2"]}, {"prs": ["a/b#1", {"ref": "c/d#3"}]}]
        self.assertEqual(main.all_prs(items), ["a/b#1", "a/b#2", "c/d#3"])


class GoldenCaseTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)
        self.engine = self.tmp / "engine"
        shutil.copytree(BUNDLE, self.engine / "bundles" / "release", ignore=shutil.ignore_patterns("__pycache__"))
        os.symlink(ENGINE / "runtime", self.engine / "runtime")
        self.workspace = self.tmp / "workspace"
        self.workspace.mkdir()
        for args in (("init", "-q"), ("config", "user.email", "t@example.com"), ("config", "user.name", "t"),
                     ("commit", "-q", "--allow-empty", "-m", "init")):
            subprocess.run(["git", "-C", str(self.workspace), *args], check=True, capture_output=True)
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
        self._env = dict(os.environ)
        self.addCleanup(self._restore)
        os.environ.update(env)

    def _restore(self):
        os.environ.clear()
        os.environ.update(self._env)

    def test_golden_cases(self):
        for name in CASES:
            with self.subTest(case=name):
                case = BUNDLE / "tests" / name
                expected = load(case / "expected.json")
                _, result = runner.run_bundle("core/release@1", case / "input.json", self.engine, self.workspace, "", self.tmp / "rt")
                self.assertEqual(result["status"], expected["status"], result["summary"])
                for text in expected.get("summary_contains", []):
                    self.assertIn(text, result["summary"])
                if expected["status"] != "success":
                    self.assertNotIn("next", result)
                    continue
                notes = result["outputs"]["notes"]
                for text in expected["contains"]:
                    self.assertIn(text, notes)
                for text in expected.get("not_contains", []):
                    self.assertNotIn(text, notes)
                self.assertEqual(result["outputs"]["items"], expected["items"])
                if "prs" in expected:
                    self.assertEqual(result["outputs"]["prs"], expected["prs"])
                self.assertEqual(runner._schema_errors(result, RESULT_SCHEMA), [])

    def test_notes_md_is_written_next_to_the_result(self):
        case = BUNDLE / "tests" / "two-items"
        env = dict(os.environ, INPUT_JSON=str(case / "input.json"), OUTPUT_DIR=str(self.tmp / "out"))
        subprocess.run([sys.executable, str(BUNDLE / "main.py")], env=env, check=True)
        notes = (self.tmp / "out" / "notes.md").read_text()
        self.assertEqual(notes, load(self.tmp / "out" / "result.json")["outputs"]["notes"])
        none = dict(env, INPUT_JSON=str(BUNDLE / "tests" / "no-items" / "input.json"), OUTPUT_DIR=str(self.tmp / "out2"))
        subprocess.run([sys.executable, str(BUNDLE / "main.py")], env=none, check=True)
        self.assertFalse((self.tmp / "out2" / "notes.md").exists())

    def test_missing_required_input_is_needs_human(self):
        data = load(BUNDLE / "tests" / "two-items" / "input.json")
        del data["version"]
        path = self.tmp / "input.json"
        path.write_text(json.dumps(data))
        _, result = runner.run_bundle("core/release@1", path, self.engine, self.workspace, "", self.tmp / "rt2")
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("version", result["summary"])


if __name__ == "__main__":
    unittest.main()
