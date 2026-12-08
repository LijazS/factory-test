"""Tests for the dev and bugfix bundles: manifests, checks (repo_commands, slop_guard, repro_check) and golden cases."""
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import yaml
from jsonschema import Draft7Validator

ENGINE = Path(__file__).resolve().parents[1]
BUNDLES = ENGINE / "bundles"
sys.path.insert(0, str(ENGINE / "actions" / "bundle-runner"))

import runner  # noqa: E402

BUNDLE_SCHEMA = json.loads((ENGINE / "schemas" / "bundle.schema.json").read_text())
RESULT_SCHEMA = json.loads((ENGINE / "schemas" / "result.schema.json").read_text())

BUGGY = 'def average(values):\n    return sum(values) / (len(values) + 1)\n'
FIXED = 'def average(values):\n    return sum(values) / len(values)\n'
REPRO_TEST = ('import unittest\nfrom calc import average\n\n\nclass T(unittest.TestCase):\n'
              '    def test_average(self):\n        self.assertEqual(average([2, 4]), 3)\n')
WEAK_TEST = ('import unittest\nfrom calc import average\n\n\nclass T(unittest.TestCase):\n'
             '    def test_zeros(self):\n        self.assertEqual(average([0, 0]), 0)\n')


def sh(cwd, *args):
    subprocess.run(args, cwd=str(cwd), check=True, capture_output=True)


def write(root, rel, text):
    path = Path(root) / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def make_repo(folder, files):
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    sh(folder, "git", "init", "-q")
    sh(folder, "git", "config", "user.email", "t@example.com")
    sh(folder, "git", "config", "user.name", "t")
    for rel, text in files.items():
        write(folder, rel, text)
    sh(folder, "git", "add", "-A")
    sh(folder, "git", "commit", "-q", "-m", "init")
    return folder


def run_script(script, env_extra, cwd):
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    env.update(env_extra)
    proc = subprocess.run([sys.executable, str(script)], env=env, cwd=str(cwd), capture_output=True, text=True)
    return proc.returncode, proc.stdout + proc.stderr


def load_module(path, name):
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class TmpTestCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)


class ManifestTests(unittest.TestCase):
    def test_manifests_valid_and_files_exist(self):
        for name in ("dev", "bugfix"):
            with self.subTest(bundle=name):
                base = BUNDLES / name
                manifest = yaml.safe_load((base / "bundle.yml").read_text())
                self.assertEqual(runner._schema_errors(manifest, BUNDLE_SCHEMA), [])
                self.assertEqual(manifest["name"], name)
                self.assertEqual(manifest["runtime"]["agent"], "claude-code")
                self.assertEqual(manifest["runtime"]["model_role"], "worker")
                self.assertEqual(manifest["runtime"]["max_turns"], 80)
                self.assertEqual(manifest["runtime"]["timeout_minutes"], 45)
                self.assertEqual(manifest["permissions"]["repos"], "target")
                self.assertEqual(manifest["permissions"]["max_files_changed"], 40)
                self.assertEqual(manifest["permissions"]["max_lines_changed"], 800)
                self.assertIn(".github/workflows/**", manifest["permissions"]["can_edit"]["deny_paths"])
                self.assertTrue((base / "README.md").is_file())
                self.assertTrue((base / manifest["prompt"]).is_file())
                for rel in manifest["agents"] + manifest["skills"] + manifest["tests"]:
                    self.assertTrue((base / rel).exists(), rel)
                for check in manifest["checks"]:
                    self.assertTrue((base / "checks" / f"{check}.py").is_file(), check)
                for rel in manifest["agents"]:
                    self.assertTrue((base / rel).read_text().startswith("---\nname: "), rel)
                for rel in manifest["skills"]:
                    self.assertTrue((base / rel / "SKILL.md").read_text().startswith("---\nname: "), rel)

    def test_dev_inputs_and_prompt_placeholders(self):
        manifest = yaml.safe_load((BUNDLES / "dev" / "bundle.yml").read_text())
        self.assertEqual(manifest["stage"], "build")
        self.assertEqual(set(manifest["inputs"]["required"]),
                         {"work_item", "config", "app", "repo", "spec_dir", "slices", "mode"})
        self.assertEqual(manifest["inputs"]["optional"], ["review_comments"])
        self.assertEqual(manifest["checks"], ["repo_commands", "slop_guard", "test_proof"])
        text = (BUNDLES / "dev" / "prompt.md").read_text()
        for key in ("work_item", "app", "repo", "spec_dir", "slices", "mode", "review_comments"):
            self.assertIn("{{" + key + "}}", text)
        for words in ("What changed", "How it was tested", "Slices covered", "slices_done", "code-review", "revise"):
            self.assertIn(words, text)
        self.assertIn("`repo:` matches the repo named above", text)  # multi-repo rule (CONTRACTS.md section 11)

    def test_bugfix_inputs_and_prompt(self):
        manifest = yaml.safe_load((BUNDLES / "bugfix" / "bundle.yml").read_text())
        self.assertEqual(manifest["stage"], "fix")
        self.assertEqual(manifest["checks"], ["repo_commands", "slop_guard", "repro_check"])
        for key in ("work_item", "config", "app", "repo"):
            self.assertIn(key, manifest["inputs"]["required"])
        text = (BUNDLES / "bugfix" / "prompt.md").read_text()
        for words in ("Failing before / Passing after", "repro", "test_files", "needs_human", "no-repro-ok", "not_in_repo"):
            self.assertIn(words, text)

    def test_shared_checks_are_identical_copies(self):
        for name in ("repo_commands.py", "slop_guard.py", "base_head.py"):
            self.assertEqual((BUNDLES / "dev" / "checks" / name).read_text(),
                             (BUNDLES / "bugfix" / "checks" / name).read_text(), name)


class RepoCommandsTests(TmpTestCase):
    script = BUNDLES / "dev" / "checks" / "repo_commands.py"

    def run_with(self, repo, **env):
        workspace = self.tmp / "ws"
        workspace.mkdir(exist_ok=True)
        input_path = self.tmp / "input.json"
        input_path.write_text(json.dumps({"repo": repo}))
        return run_script(self.script, dict(WORKSPACE=str(workspace), INPUT_JSON=str(input_path), **env), workspace)

    def test_all_pass_and_empty_commands_are_skipped(self):
        code, out = self.run_with({"build": "", "test": "echo tested > ran.txt", "lint": None})
        self.assertEqual(code, 0, out)
        self.assertTrue((self.tmp / "ws" / "ran.txt").is_file())  # ran inside the workspace
        self.assertIn("test passed", out)
        self.assertEqual(out.strip().splitlines()[-1], "PROOF: passed test `echo tested > ran.txt`")

    def test_failures_are_recorded_and_all_commands_still_run(self):
        code, out = self.run_with({"build": "exit 3", "test": "echo boom; exit 1", "lint": "touch lint-ran"})
        self.assertEqual(code, 1)
        self.assertIn("repo_commands FAILED: build, test", out)
        self.assertIn("boom", out)
        self.assertTrue((self.tmp / "ws" / "lint-ran").is_file())
        self.assertTrue(out.strip().splitlines()[-1].startswith("PROOF: FAILED build, test"), out)

    def test_single_failure(self):
        code, out = self.run_with({"build": "true", "test": "true", "lint": "false"})
        self.assertEqual(code, 1)
        lines = out.strip().splitlines()
        self.assertEqual(lines[-2], "repo_commands FAILED: lint")
        self.assertTrue(lines[-1].startswith("PROOF: FAILED lint (ran build `true`; test `true`; lint `false`)"), out)

    def test_no_commands_passes_with_note(self):
        code, out = self.run_with({"name": "acme/x", "build": "", "test": "  "})
        self.assertEqual(code, 0)
        self.assertIn("no build, test or lint command", out)
        self.assertIn("PROOF: no build, test or lint command is configured", out)

    def test_timeout_counts_as_failure(self):
        code, out = self.run_with({"test": "sleep 5"}, FACTORY_COMMAND_TIMEOUT_S="1")
        self.assertEqual(code, 1)
        self.assertIn("timed out", out)

    def test_unreadable_input_fails(self):
        code, out = run_script(self.script, {"WORKSPACE": str(self.tmp), "INPUT_JSON": str(self.tmp / "nope.json")}, self.tmp)
        self.assertEqual(code, 1)
        self.assertIn("INPUT_JSON", out)


class SlopGuardWrapperTests(TmpTestCase):
    def tree(self, rules=None):
        """A copy of <engine>/bundles/dev/checks/slop_guard.py with an optional sibling slop-guard/rules.py."""
        checks = self.tmp / "bundles" / "dev" / "checks"
        checks.mkdir(parents=True)
        shutil.copyfile(BUNDLES / "dev" / "checks" / "slop_guard.py", checks / "slop_guard.py")
        if rules is not None:
            write(self.tmp / "bundles" / "slop-guard", "rules.py", rules)
        return checks / "slop_guard.py"

    def test_missing_rules_fails(self):
        code, out = run_script(self.tree(), {"WORKSPACE": str(self.tmp)}, self.tmp)
        self.assertEqual(code, 1)
        self.assertIn("slop-guard not found", out)

    def test_rules_exit_code_and_env_are_passed_through(self):
        rules = ("import os, sys\nprint('ws=' + os.environ['WORKSPACE'], 'base=' + os.environ.get('BASE_SHA', ''))\n"
                 "sys.exit(3)\n")
        script = self.tree(rules)
        code, out = run_script(script, {"WORKSPACE": "/the/ws", "BASE_SHA": "abc"}, self.tmp)
        self.assertEqual(code, 3)
        self.assertIn("ws=/the/ws base=abc", out)

    def test_passing_rules(self):
        code, _ = run_script(self.tree("pass\n"), {"WORKSPACE": str(self.tmp)}, self.tmp)
        self.assertEqual(code, 0)


def base_head():
    """The shared module repro_check and test_proof import; tests patch its run_command."""
    sys.path.insert(0, str(BUNDLES / "bugfix" / "checks"))
    try:
        import base_head as module
    finally:
        sys.path.pop(0)
    return module


class ReproCheckTests(TmpTestCase):
    script = BUNDLES / "bugfix" / "checks" / "repro_check.py"

    def setUp(self):
        super().setUp()
        self.ws = make_repo(self.tmp / "ws", {"calc.py": BUGGY, "README.md": "x\n"})

    def apply(self, test_text=REPRO_TEST, fix=True):
        if fix:
            write(self.ws, "calc.py", FIXED)
        write(self.ws, "test_calc.py", test_text)

    def env(self, repro=None, labels=("type:bug",), status="success"):
        outputs = {"slug": "x", "repro": repro if repro is not None
                   else {"test_files": ["test_calc.py"], "command": "python3 -m unittest test_calc"}}
        (self.tmp / "result.json").write_text(json.dumps({"status": status, "summary": "s", "outputs": outputs}))
        (self.tmp / "input.json").write_text(json.dumps({"work_item": {"number": 1, "labels": list(labels)}}))
        return {"WORKSPACE": str(self.ws), "RESULT_PATH": str(self.tmp / "result.json"),
                "INPUT_JSON": str(self.tmp / "input.json")}

    def stashes(self):
        return subprocess.run(["git", "-C", str(self.ws), "stash", "list"], capture_output=True, text=True).stdout.strip()

    def assert_restored(self):
        self.assertEqual((self.ws / "calc.py").read_text(), FIXED)
        self.assertTrue((self.ws / "test_calc.py").is_file())
        self.assertEqual(self.stashes(), "")

    def test_passes_when_test_fails_before_and_passes_after(self):
        self.apply()
        code, out = run_script(self.script, self.env(), self.ws)
        self.assertEqual(code, 0, out)
        self.assertIn("repro_check: ok", out)
        proof = out.strip().splitlines()[-1]
        self.assertTrue(proof.startswith("PROOF: repro test test_calc.py fails without the fix (exit "), proof)
        self.assertIn("and passes with it; command `python3 -m unittest test_calc`", proof)
        self.assert_restored()

    def test_bug_in_another_repo_passes_without_a_repro(self):
        env = self.env()
        (self.tmp / "result.json").write_text(json.dumps(
            {"status": "success", "summary": "s", "outputs": {"not_in_repo": True}}))
        code, out = run_script(self.script, env, self.ws)
        self.assertEqual(code, 0, out)
        self.assertIn("not in this repo", out)
        self.assertIn("PROOF: the bug is not in this repo", out)

    def test_test_that_does_not_fail_before_is_rejected(self):
        self.apply(WEAK_TEST)
        code, out = run_script(self.script, self.env(), self.ws)
        self.assertEqual(code, 1)
        self.assertIn("does not fail without the fix", out)
        self.assert_restored()

    def test_test_that_fails_after_is_rejected(self):
        self.apply(fix=False)  # test added, bug not fixed
        write(self.ws, "other.py", "x = 1\n")  # some non-test change, so there is something to stash
        code, out = run_script(self.script, self.env(), self.ws)
        self.assertEqual(code, 1)
        self.assertIn("does not pass with the fix", out)
        self.assertEqual((self.ws / "calc.py").read_text(), BUGGY)
        self.assertEqual(self.stashes(), "")

    def test_untracked_fix_files_are_stashed_and_restored(self):
        write(self.ws, "calc.py", "from helper import divisor\n\n\ndef average(values):\n    return sum(values) / divisor(values)\n")
        write(self.ws, "helper.py", "def divisor(values):\n    return len(values)\n")
        write(self.ws, "test_calc.py", REPRO_TEST)
        code, out = run_script(self.script, self.env(), self.ws)
        self.assertEqual(code, 0, out)
        self.assertTrue((self.ws / "helper.py").is_file())
        self.assertIn("helper", (self.ws / "calc.py").read_text())
        self.assertEqual(self.stashes(), "")

    def test_changed_repro_test_inside_tracked_file_stays_during_the_before_run(self):
        # an existing tracked test file that was modified counts as a test file and is not stashed
        write(self.ws, "test_calc.py", "import unittest\n")
        sh(self.ws, "git", "add", "-A")
        sh(self.ws, "git", "commit", "-q", "-m", "tests")
        self.apply()
        code, out = run_script(self.script, self.env(), self.ws)
        self.assertEqual(code, 0, out)
        self.assert_restored()

    def test_no_test_files(self):
        self.apply(fix=True)
        for repro in ({"test_files": [], "command": ""}, {}):
            code, out = run_script(self.script, self.env(repro=repro), self.ws)
            self.assertEqual(code, 1)
            self.assertIn("no repro test", out)
        code, out = run_script(self.script, self.env(repro={"test_files": [], "command": ""}, labels=["type:bug", "no-repro-ok"]), self.ws)
        self.assertEqual(code, 0, out)
        self.assertIn("no-repro-ok", out)

    def test_missing_command_and_bad_paths(self):
        self.apply()
        for repro, text in (({"test_files": ["test_calc.py"]}, "command is missing"),
                            ({"test_files": ["ghost.py"], "command": "true"}, "does not exist"),
                            ({"test_files": ["../x.py"], "command": "true"}, "outside the workspace")):
            code, out = run_script(self.script, self.env(repro=repro), self.ws)
            self.assertEqual(code, 1, out)
            self.assertIn(text, out)

    def test_only_tests_changed(self):
        self.apply(fix=False)
        code, out = run_script(self.script, self.env(), self.ws)
        self.assertEqual(code, 1)
        self.assertIn("only test files changed", out)

    def test_unchanged_test_file_is_rejected(self):
        write(self.ws, "calc.py", FIXED)
        code, out = run_script(self.script, self.env(repro={"test_files": ["README.md"], "command": "true"}), self.ws)
        self.assertEqual(code, 1)
        self.assertIn("new or changed", out)

    def test_not_a_success_is_skipped(self):
        code, out = run_script(self.script, self.env(status="needs_human"), self.ws)
        self.assertEqual(code, 0)
        self.assertIn("skipped", out)

    def test_workspace_is_restored_when_the_second_run_errors(self):
        self.apply()
        module = load_module(self.script, "repro_check_under_test")
        calls = []

        def flaky(command, workspace):
            calls.append(command)
            if len(calls) == 2:
                raise subprocess.TimeoutExpired(command, 1)
            return 0, ""

        with mock.patch.dict(os.environ, self.env()), mock.patch.object(base_head(), "run_command", flaky):
            code = module.main()
        self.assertEqual(code, 1)
        self.assertEqual(len(calls), 2)
        self.assert_restored()

    def test_slow_command_times_out_and_workspace_is_restored(self):
        self.apply()
        env = dict(self.env(repro={"test_files": ["test_calc.py"], "command": "sleep 5"}), FACTORY_COMMAND_TIMEOUT_S="1")
        code, out = run_script(self.script, env, self.ws)
        self.assertEqual(code, 1)
        self.assert_restored()

    def test_pop_conflict_is_reported_and_stash_kept(self):
        self.apply()
        module = load_module(self.script, "repro_check_conflict")
        calls = []

        def meddling(command, workspace):
            calls.append(command)
            if len(calls) == 2:  # the "before" run leaves a file that clashes with the stashed fix
                write(workspace, "calc.py", "# meddled\n")
            return (0, "") if len(calls) == 1 else (1, "")

        with mock.patch.dict(os.environ, self.env()), mock.patch.object(base_head(), "run_command", meddling):
            code = module.main()
        self.assertEqual(code, 1)
        self.assertIn("factory-repro-check", self.stashes())


class TestProofTests(TmpTestCase):
    """B8: the dev bundle's new tests fail on the base and pass with the change."""
    script = BUNDLES / "dev" / "checks" / "test_proof.py"
    CRITERIA = [{"criterion": "Average of a list", "tests": ["test_average"]}]

    def setUp(self):
        super().setUp()
        self.ws = make_repo(self.tmp / "ws", {"calc.py": BUGGY, "README.md": "x\n"})
        write(self.ws, "calc.py", FIXED)
        write(self.ws, "test_calc.py", REPRO_TEST)

    def run_check(self, tests=None, labels=("type:feature",), status="success"):
        tests = {"files": ["test_calc.py"], "command": "python3 -m unittest test_calc", "criteria": self.CRITERIA} if tests is None else tests
        (self.tmp / "result.json").write_text(json.dumps({"status": status, "summary": "s", "outputs": {"tests": tests}}))
        (self.tmp / "input.json").write_text(json.dumps({"work_item": {"labels": list(labels)}}))
        return run_script(self.script, {"WORKSPACE": str(self.ws), "RESULT_PATH": str(self.tmp / "result.json"),
                                        "INPUT_JSON": str(self.tmp / "input.json")}, self.ws)

    def test_tests_that_fail_on_the_base_and_pass_on_the_head(self):
        code, out = self.run_check()
        self.assertEqual(code, 0, out)
        self.assertIn("PROOF: 1 criteria covered; tests in test_calc.py fail on the base", out.strip().splitlines()[-1])
        self.assertEqual((self.ws / "calc.py").read_text(), FIXED)

    def test_tests_that_fail_with_the_change_are_rejected(self):
        write(self.ws, "calc.py", BUGGY)
        write(self.ws, "other.py", "x = 1\n")  # some non-test change, so there is something to stash
        code, out = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("does not pass with the fix", out)  # the buggy code fails its own test

    def test_tests_that_pass_without_the_change_are_rejected(self):
        write(self.ws, "calc.py", BUGGY)
        write(self.ws, "other.py", "x = 1\n")
        write(self.ws, "test_calc.py", "import unittest\n\nclass T(unittest.TestCase):\n    def test_ok(self):\n        self.assertTrue(True)\n")
        code, out = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("does not fail without the fix", out)
        self.assertTrue((self.ws / "other.py").is_file())

    def test_missing_tests_or_criteria_need_the_label(self):
        for tests in ({}, {"files": ["test_calc.py"], "command": "x", "criteria": []}):
            code, out = self.run_check(tests)
            self.assertEqual(code, 1, out)
            self.assertIn("no-test-proof-ok", out)
        code, out = self.run_check({}, labels=("no-test-proof-ok",))
        self.assertEqual(code, 0, out)

    def test_bad_criteria_and_command_and_paths(self):
        base = {"files": ["test_calc.py"], "command": "python3 -m unittest test_calc"}
        for tests, words in ((dict(base, criteria=[{"criterion": "x", "tests": []}]), "non-empty tests list"),
                             (dict(base, criteria=["x"]), "non-empty tests list"),
                             (dict(base, command="", criteria=self.CRITERIA), "command is missing"),
                             (dict(base, files=["nope.py"], criteria=self.CRITERIA), "does not exist")):
            code, out = self.run_check(tests)
            self.assertEqual(code, 1, out)
            self.assertIn(words, out)

    def test_not_a_success_is_skipped(self):
        code, out = self.run_check(status="needs_human")
        self.assertEqual(code, 0, out)


class GoldenCaseTests(TmpTestCase):
    """Run each golden case through the runner with the fake adapter on a temp git repo."""

    def setUp(self):
        super().setUp()
        self._env = dict(os.environ)
        self.addCleanup(self._restore_env)
        os.environ["PYTHONDONTWRITEBYTECODE"] = "1"

    def _restore_env(self):
        os.environ.clear()
        os.environ.update(self._env)

    def run_case(self, bundle, case):
        case_dir = BUNDLES / bundle / "tests" / case
        engine = self.tmp / "engine"
        shutil.copytree(BUNDLES / bundle, engine / "bundles" / bundle)
        os.symlink(ENGINE / "runtime", engine / "runtime")
        os.symlink(BUNDLES / "slop-guard", engine / "bundles" / "slop-guard")  # the real slop-guard; a missing one fails the check
        manifest_path = engine / "bundles" / bundle / "bundle.yml"
        manifest = yaml.safe_load(manifest_path.read_text())
        manifest["runtime"]["agent"] = "fake"
        manifest_path.write_text(yaml.safe_dump(manifest))

        workspace = self.tmp / "workspace"
        base = case_dir / "base"
        if base.is_dir():
            shutil.copytree(base, workspace)
        else:
            write(workspace, "README.md", "x\n")
        make_repo(workspace, {})

        os.environ["FACTORY_FAKE_RESULT"] = str(case_dir / "fake_result.json")
        os.environ["FACTORY_FAKE_FILES"] = str(case_dir / "files")
        _, result = runner.run_bundle(f"core/{bundle}@1", case_dir / "input.json", engine, workspace, "", self.tmp / "rt")
        return result, workspace

    def check_expected(self, bundle, case):
        result, workspace = self.run_case(bundle, case)
        expected = json.loads((BUNDLES / bundle / "tests" / case / "expected.json").read_text())
        self.assertEqual(result["status"], expected["status"], result["summary"])
        for text in expected.get("summary_contains", []):
            self.assertIn(text, result["summary"])
        details = " ".join(c["detail"] for c in result.get("checks", []))
        for text in expected.get("check_detail_contains", []):
            self.assertIn(text, details)
        passed = {c["name"] for c in result.get("checks", []) if c["passed"]}
        for name in expected.get("checks_passed", []):
            self.assertIn(name, passed, result.get("checks"))
        if expected["status"] == "success":
            self.assertEqual(result["next"], "code-review")
            self.assertEqual(runner._schema_errors(result, RESULT_SCHEMA), [])
        else:
            self.assertNotIn("next", result)
        return result, workspace

    def test_every_listed_case_has_an_expected_result(self):
        for bundle in ("dev", "bugfix"):
            manifest = yaml.safe_load((BUNDLES / bundle / "bundle.yml").read_text())
            for rel in manifest["tests"]:
                for name in ("input.json", "fake_result.json", "expected.json"):
                    self.assertTrue((BUNDLES / bundle / rel / name).is_file(), f"{bundle}/{rel}/{name}")

    def test_dev_good(self):
        result, workspace = self.check_expected("dev", "good")
        self.assertEqual(result["outputs"]["slices_done"], [1])
        for heading in ("What changed", "How it was tested", "Slices covered"):
            self.assertIn(heading, result["outputs"]["pr_body"])
        self.assertTrue((workspace / "test_app.py").is_file())

    def test_dev_bad_workflow_edit(self):
        self.check_expected("dev", "bad-workflow-edit")

    def test_dev_failing_tests_are_needs_human(self):
        case_dir = BUNDLES / "dev" / "tests" / "good"
        input_path = self.tmp / "failing-input.json"
        data = json.loads((case_dir / "input.json").read_text())
        data["repo"]["test"] = "echo 'FAIL: test_x' && exit 1"
        input_path.write_text(json.dumps(data))
        shutil.copytree(BUNDLES / "dev", self.tmp / "engine" / "bundles" / "dev")
        os.symlink(ENGINE / "runtime", self.tmp / "engine" / "runtime")
        os.symlink(BUNDLES / "slop-guard", self.tmp / "engine" / "bundles" / "slop-guard")
        manifest_path = self.tmp / "engine" / "bundles" / "dev" / "bundle.yml"
        manifest = yaml.safe_load(manifest_path.read_text())
        manifest["runtime"]["agent"] = "fake"
        manifest_path.write_text(yaml.safe_dump(manifest))
        workspace = make_repo(self.tmp / "workspace", {"README.md": "x\n"})
        os.environ["FACTORY_FAKE_RESULT"] = str(case_dir / "fake_result.json")
        os.environ["FACTORY_FAKE_FILES"] = str(case_dir / "files")
        _, result = runner.run_bundle("core/dev@1", input_path, self.tmp / "engine", workspace, "", self.tmp / "rt")
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("repo_commands", result["summary"])

    def test_bugfix_good(self):
        result, workspace = self.check_expected("bugfix", "good")
        self.assertEqual(result["outputs"]["repro"]["test_files"], ["test_calc.py"])
        self.assertIn("Failing before / Passing after", result["outputs"]["pr_body"])
        self.assertIn("len(values)", (workspace / "calc.py").read_text())
        self.assertNotIn("+ 1", (workspace / "calc.py").read_text())

    def test_bugfix_no_repro(self):
        self.check_expected("bugfix", "no-repro")

    def test_bugfix_no_repro_allowed_with_label(self):
        case_dir = BUNDLES / "bugfix" / "tests" / "no-repro"
        data = json.loads((case_dir / "input.json").read_text())
        data["work_item"]["labels"].append("no-repro-ok")
        tmp_case = self.tmp / "case"
        shutil.copytree(case_dir, tmp_case)
        (tmp_case / "input.json").write_text(json.dumps(data))
        shutil.copytree(BUNDLES / "bugfix", self.tmp / "engine" / "bundles" / "bugfix")
        os.symlink(ENGINE / "runtime", self.tmp / "engine" / "runtime")
        os.symlink(BUNDLES / "slop-guard", self.tmp / "engine" / "bundles" / "slop-guard")
        manifest_path = self.tmp / "engine" / "bundles" / "bugfix" / "bundle.yml"
        manifest = yaml.safe_load(manifest_path.read_text())
        manifest["runtime"]["agent"] = "fake"
        manifest_path.write_text(yaml.safe_dump(manifest))
        workspace = make_repo(self.tmp / "workspace", {"calc.py": BUGGY})
        os.environ["FACTORY_FAKE_RESULT"] = str(tmp_case / "fake_result.json")
        os.environ["FACTORY_FAKE_FILES"] = str(tmp_case / "files")
        _, result = runner.run_bundle("core/bugfix@1", tmp_case / "input.json", self.tmp / "engine", workspace, "", self.tmp / "rt")
        self.assertEqual(result["status"], "success", result["summary"])


if __name__ == "__main__":
    unittest.main()
