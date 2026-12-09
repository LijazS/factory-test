import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml
from jsonschema import Draft7Validator

ENGINE = Path(__file__).resolve().parents[1]
ROOT = ENGINE.parents[1]
sys.path.insert(0, str(ENGINE / "actions" / "bundle-runner"))

import runner  # noqa: E402

BUNDLE_SCHEMA = json.loads((ENGINE / "schemas" / "bundle.schema.json").read_text())
RESULT_SCHEMA = json.loads((ENGINE / "schemas" / "result.schema.json").read_text())
EXAMPLE = ROOT / "software-factory" / "examples" / "bundle.yml"

OK_RESULT = {"status": "success", "summary": "all good", "next": "spec-review"}


def manifest(**extra):
    base = {
        "name": "demo",
        "version": "1.0.0",
        "stage": "spec",
        "description": "Demo bundle.",
        "runtime": {"agent": "fake", "max_turns": 5, "timeout_minutes": 2},
        "prompt": "prompt.md",
        "inputs": {"required": ["work_item"]},
    }
    base.update(extra)
    return base


def write_bundle(folder, man, prompt="Title: {{work_item}}\nMissing: {{nope}}\n", checks=None):
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "bundle.yml").write_text(yaml.safe_dump(man))
    if man.get("prompt"):
        (folder / "prompt.md").write_text(prompt)
    for name, body in (checks or {}).items():
        (folder / "checks").mkdir(exist_ok=True)
        (folder / "checks" / f"{name}.py").write_text(body)
    return folder


def git(workspace, *args):
    subprocess.run(["git", "-C", str(workspace), *args], check=True, capture_output=True)


class RunnerTestCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        tmp = Path(self._tmp.name)
        self.workspace = tmp / "workspace"
        self.workspace.mkdir()
        git(self.workspace, "init", "-q")
        git(self.workspace, "config", "user.email", "t@example.com")
        git(self.workspace, "config", "user.name", "t")
        (self.workspace / "README.md").write_text("hello\n")
        git(self.workspace, "add", "-A")
        git(self.workspace, "commit", "-q", "-m", "init")
        # Fake engine: its own bundles/, the real runtime adapters.
        self.engine = tmp / "engine"
        (self.engine / "bundles").mkdir(parents=True)
        os.symlink(ENGINE / "runtime", self.engine / "runtime")
        self.runner_temp = tmp / "runner-temp"
        self.input_path = tmp / "in.json"
        self.input_path.write_text(json.dumps({"work_item": {"number": 1, "title": "Add coupons"}}))
        self.tmp = tmp
        self._env = dict(os.environ)
        self.addCleanup(self._restore_env)

    def _restore_env(self):
        os.environ.clear()
        os.environ.update(self._env)

    def engine_bundle(self, man, **kw):
        return write_bundle(self.engine / "bundles" / man["name"], man, **kw)

    def fake_result(self, result, files=None):
        path = self.tmp / "fake_result.json"
        path.write_text(json.dumps(result))
        os.environ["FACTORY_FAKE_RESULT"] = str(path)
        os.environ.pop("FACTORY_FAKE_FILES", None)
        if files:
            folder = self.tmp / "fake_files"
            for rel, content in files.items():
                (folder / rel).parent.mkdir(parents=True, exist_ok=True)
                (folder / rel).write_text(content)
            os.environ["FACTORY_FAKE_FILES"] = str(folder)

    def run_bundle(self, ref="core/demo@1"):
        path, result = runner.run_bundle(ref, self.input_path, self.engine, self.workspace, "", self.runner_temp)
        self.assertEqual(json.loads(Path(path).read_text()), result)  # the file matches what is returned
        return result


class SchemaTest(unittest.TestCase):
    def test_schemas_are_valid_draft7(self):
        Draft7Validator.check_schema(BUNDLE_SCHEMA)
        Draft7Validator.check_schema(RESULT_SCHEMA)

    def test_reference_bundle_example_is_valid(self):
        data = yaml.safe_load(EXAMPLE.read_text())
        self.assertEqual(runner._schema_errors(data, BUNDLE_SCHEMA), [])

    def test_claude_code_bundle_needs_prompt(self):
        data = manifest(runtime={"agent": "claude-code"})
        del data["prompt"]
        self.assertTrue(runner._schema_errors(data, BUNDLE_SCHEMA))

    def test_result_schema(self):
        self.assertEqual(runner._schema_errors(OK_RESULT, RESULT_SCHEMA), [])
        self.assertTrue(runner._schema_errors({"status": "maybe", "summary": "x"}, RESULT_SCHEMA))
        self.assertTrue(runner._schema_errors({"status": "success"}, RESULT_SCHEMA))


class ResolveTest(RunnerTestCase):
    def setUp(self):
        super().setUp()
        self.overrides = self.workspace.parent / "overrides"
        self.overrides.mkdir(exist_ok=True)

    def test_engine_copy_used_without_override(self):
        self.engine_bundle(manifest())
        found = runner.resolve_bundle("core/demo@1", self.overrides, self.engine)
        self.assertEqual(found, self.engine / "bundles" / "demo")

    def test_overrides_path_override_is_used(self):
        self.engine_bundle(manifest())
        override = write_bundle(self.overrides / "demo", manifest(version="1.4.2"))
        self.assertEqual(runner.resolve_bundle("core/demo@1", self.overrides, self.engine), override)

    def test_workspace_override_is_ignored(self):
        self.engine_bundle(manifest())
        write_bundle(self.workspace / "bundles" / "demo", manifest(version="1.4.2"))
        for overrides in (self.overrides, ""):
            found = runner.resolve_bundle("core/demo@1", overrides, self.engine)
            self.assertEqual(found, self.engine / "bundles" / "demo")

    def test_override_with_other_major_is_ignored(self):
        self.engine_bundle(manifest())
        write_bundle(self.overrides / "demo", manifest(version="2.0.0"))
        found = runner.resolve_bundle("core/demo@1", self.overrides, self.engine)
        self.assertEqual(found, self.engine / "bundles" / "demo")

    def test_missing_bundle_and_bad_reference(self):
        with self.assertRaises(runner.FactoryError):
            runner.resolve_bundle("core/nothing@1", self.overrides, self.engine)
        with self.assertRaises(runner.FactoryError):
            runner.resolve_bundle("spec", self.overrides, self.engine)

    def test_missing_bundle_gives_needs_human(self):
        result = self.run_bundle("core/nothing@1")
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("not found", result["summary"])

    def test_load_manifest_rejects_invalid(self):
        folder = write_bundle(self.tmp / "bad", {"name": "bad"})
        with self.assertRaises(runner.FactoryError):
            runner.load_manifest(folder)


class InputsAndPromptTest(RunnerTestCase):
    def test_required_input_check(self):
        man = manifest(inputs={"required": ["work_item", "config"]})
        runner.check_inputs(man, {"work_item": {}, "config": {}})
        with self.assertRaises(runner.FactoryError) as ctx:
            runner.check_inputs(man, {"work_item": {}})
        self.assertIn("config", str(ctx.exception))

    def test_missing_input_gives_needs_human(self):
        self.engine_bundle(manifest(inputs={"required": ["work_item", "config"]}))
        self.fake_result(OK_RESULT)
        result = self.run_bundle()
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("config", result["summary"])

    def test_render_prompt_inserts_json(self):
        text = runner.render_prompt("A {{ title }} B {{items}} C {{none}}", {"title": "x", "items": [1]})
        self.assertEqual(text, 'A "x" B [\n  1\n] C null')

    def test_prepare_run_writes_input_and_prompt(self):
        folder = write_bundle(self.tmp / "b", manifest())
        paths = runner.prepare_run(manifest(), {"work_item": {"title": "T"}}, folder, self.tmp / "run")
        data = json.loads(paths["input_file"].read_text())
        self.assertEqual(data["stage"], "spec")
        self.assertEqual({k: data["bundle"][k] for k in ("name", "version", "runtime", "model")},
                         {"name": "demo", "version": "1.0.0", "runtime": "fake", "model": ""})
        # what the receipt records about the code that ran (CONTRACTS section 14)
        self.assertEqual(data["bundle"]["hash"], hashlib.sha256((folder / "bundle.yml").read_bytes()).hexdigest())
        self.assertEqual(data["bundle"]["prompt_sha256"], hashlib.sha256((folder / "prompt.md").read_bytes()).hexdigest())  # the template, not the rendered prompt
        self.assertEqual(set(data["bundle"]), {"name", "version", "runtime", "model", "hash", "prompt_sha256", "engine"})
        again = runner.prepare_run(manifest(), {"work_item": {}}, folder, self.tmp / "run2", "opus")
        self.assertEqual(json.loads(again["input_file"].read_text())["bundle"]["model"], "opus")
        prompt = paths["prompt_file"].read_text()
        self.assertIn('"title": "T"', prompt)
        self.assertIn(str(paths["out_dir"] / "result.json"), prompt)
        self.assertIn("OUTPUT_DIR) is: " + str(paths["out_dir"]), prompt)
        self.assertTrue(paths["out_dir"].is_absolute())
        self.assertIn("Do not create branches", prompt)
        self.assertTrue(paths["out_dir"].is_dir())

    def test_copy_agents_and_skills(self):
        folder = write_bundle(self.tmp / "b", manifest())
        (folder / "agents").mkdir()
        (folder / "agents" / "helper.md").write_text("agent")
        (folder / "skills" / "s1").mkdir(parents=True)
        (folder / "skills" / "s1" / "SKILL.md").write_text("skill")
        man = manifest(agents=["agents/helper.md"], skills=["skills/s1"])
        runner.copy_agents_and_skills(man, folder, self.workspace)
        self.assertEqual((self.workspace / ".claude/agents/helper.md").read_text(), "agent")
        self.assertEqual((self.workspace / ".claude/skills/s1/SKILL.md").read_text(), "skill")


class TokenBudgetTest(RunnerTestCase):
    """B10: turn limits by tier, the explorer's model, and the repo map."""

    def test_max_turns_by_tier(self):
        man = manifest(runtime={"agent": "claude-code", "max_turns": 80})
        item = lambda *labels: {"work_item": {"labels": list(labels)}}  # noqa: E731
        self.assertEqual(runner.max_turns(man, item("tier:1")), 25)
        self.assertEqual(runner.max_turns(man, item("tier:2")), 60)
        self.assertEqual(runner.max_turns(man, item("tier:3")), 80)
        self.assertEqual(runner.max_turns(man, {}), 80)
        self.assertEqual(runner.max_turns(manifest(runtime={"agent": "fake", "max_turns": 10}), item("tier:2")), 10)
        config = {"models": {"max_turns": {"1": 30}}}
        self.assertEqual(runner.max_turns(man, dict(item("tier:1"), config=config)), 30)
        self.assertEqual(runner.max_turns(man, dict(item("tier:2"), config=config)), 60)
        self.assertEqual(runner.max_turns(man, dict(item("tier:1"), config={"models": {"max_turns": {"1": "x"}}})), 25)

    def test_explorer_agent_gets_the_explore_model(self):
        folder = write_bundle(self.tmp / "b", manifest())
        (folder / "agents").mkdir()
        agent = "---\nname: x-explorer\nmodel: opus\ntools: Read\n---\n\nBody\n"
        (folder / "agents" / "x-explorer.md").write_text(agent)
        (folder / "agents" / "worker.md").write_text(agent)
        man = manifest(agents=["agents/x-explorer.md", "agents/worker.md"])
        runner.copy_agents_and_skills(man, folder, self.workspace)
        text = (self.workspace / ".claude/agents/x-explorer.md").read_text()
        self.assertEqual(text, "---\nname: x-explorer\ntools: Read\nmodel: haiku\n---\n\nBody\n")
        self.assertEqual((self.workspace / ".claude/agents/worker.md").read_text(), agent)
        runner.copy_agents_and_skills(man, folder, self.workspace, {"config": {"models": {"explore": "sonnet"}}})
        self.assertIn("model: sonnet", (self.workspace / ".claude/agents/x-explorer.md").read_text())
        runner.copy_agents_and_skills(man, folder, self.workspace, {"config": {"models": {"explore": "bad name; rm"}}})
        self.assertIn("model: haiku", (self.workspace / ".claude/agents/x-explorer.md").read_text())

    def test_repo_map_counts_folders_and_adds_the_repo_notes(self):
        for rel in ("src/api/v1/deep/a.py", "src/api/b.py", "src/c.py", "docs/d.md"):
            (self.workspace / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.workspace / rel).write_text("x\n")
        (self.workspace / "AGENTS.md").write_text("Rule one.\n" + "y" * 5000)
        git(self.workspace, "add", "-A")
        text = runner.repo_map(self.workspace)
        self.assertIn("src/ (3)", text)
        self.assertIn("  src/api/ (2)", text)
        self.assertIn("    src/api/v1/ (1)", text)
        self.assertNotIn("deep/", text)
        self.assertIn("Top-level files: AGENTS.md, README.md", text)
        self.assertIn("Rule one.", text)
        self.assertLess(len(text), 6000 + 2000 + 300)

    def test_repo_map_is_cut_at_6_kb(self):
        for i in range(400):
            (self.workspace / f"folder-number-{i:04d}").mkdir()
            (self.workspace / f"folder-number-{i:04d}" / "f.txt").write_text("x")
        git(self.workspace, "add", "-A")
        text = runner.repo_map(self.workspace)
        self.assertLessEqual(len(text.encode()), 6100)
        self.assertIn("map cut at 6 KB", text)

    def test_prompt_with_repo_map_gets_the_file(self):
        man = manifest()
        folder = write_bundle(self.tmp / "b", man, prompt="Map: {{repo_map}}\n")
        paths = runner.prepare_run(man, {"work_item": {}}, folder, self.tmp / "run", "", self.workspace)
        self.assertIn("Repo map", (paths["run_dir"] / "repo-map.md").read_text())
        self.assertIn(str(paths["run_dir"] / "repo-map.md"), paths["prompt_file"].read_text())
        plain = write_bundle(self.tmp / "b2", man)
        again = runner.prepare_run(man, {"work_item": {}}, plain, self.tmp / "run2", "", self.workspace)
        self.assertFalse((again["run_dir"] / "repo-map.md").exists())


class AdapterFlowTest(RunnerTestCase):
    def test_fake_adapter_success(self):
        self.engine_bundle(manifest())
        self.fake_result(OK_RESULT)
        result = self.run_bundle()
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["next"], "spec-review")
        prompt = (self.runner_temp / "factory-run" / "demo" / "prompt.md").read_text()
        self.assertIn("Add coupons", prompt)

    def test_missing_result_is_needs_human(self):
        self.engine_bundle(manifest())
        os.environ.pop("FACTORY_FAKE_RESULT", None)
        result = self.run_bundle()
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("no result.json", result["summary"])

    def test_invalid_result_is_needs_human_and_keeps_summary(self):
        self.engine_bundle(manifest())
        self.fake_result({"status": "great", "summary": "my summary", "next": "x"})
        result = self.run_bundle()
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("my summary", result["summary"])
        self.assertIn("invalid", result["summary"])
        self.assertNotIn("next", result)

    def test_failing_check_is_needs_human(self):
        man = manifest(checks=["good", "bad"])
        self.engine_bundle(man, checks={
            "good": "import os\nassert os.path.isfile(os.environ['RESULT_PATH'])\nassert os.path.isfile(os.environ['INPUT_JSON'])\n",
            "bad": "import sys\nprint('boom')\nsys.exit(3)\n",
        })
        self.fake_result(OK_RESULT)
        result = self.run_bundle()
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("all good", result["summary"])
        by_name = {c["name"]: c for c in result["checks"]}
        self.assertTrue(by_name["good"]["passed"])
        self.assertFalse(by_name["bad"]["passed"])
        self.assertIn("boom", by_name["bad"]["detail"])

    def test_failed_check_detail_is_the_last_15_lines(self):
        man = manifest(checks=["bad"])
        self.engine_bundle(man, checks={"bad": "import sys\nfor i in range(60):\n    print('line', i)\nsys.exit(1)\n"})
        self.fake_result(OK_RESULT)
        detail = self.run_bundle()["checks"][0]["detail"].splitlines()
        self.assertEqual(len(detail), 15)
        self.assertEqual(detail[-1], "line 59")

    def test_passing_checks_keep_success(self):
        self.engine_bundle(manifest(checks=["good"]), checks={"good": "pass\n"})
        self.fake_result(OK_RESULT)
        result = self.run_bundle()
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["checks"], [{"name": "good", "passed": True, "detail": ""}])

    def test_check_proof_line_becomes_summary(self):
        man = manifest(checks=["proud", "plain", "failing"])
        self.engine_bundle(man, checks={
            "proud": "print('PROOF: first')\nprint('noise')\nprint('PROOF: tests passed: npm test')\nprint('trailing')\n",
            "plain": "print('no proof here')\n",
            "failing": "import sys\nprint('PROOF: repro does not fail without the fix')\nsys.exit(1)\n",
        })
        self.fake_result(OK_RESULT)
        by_name = {c["name"]: c for c in self.run_bundle()["checks"]}
        self.assertEqual(by_name["proud"]["summary"], "tests passed: npm test")
        self.assertNotIn("summary", by_name["plain"])
        self.assertEqual(by_name["failing"]["summary"], "repro does not fail without the fix")
        self.assertFalse(by_name["failing"]["passed"])

    def test_proof_summary_only_reads_lines_that_start_with_the_prefix(self):
        self.assertEqual(runner.proof_summary("a\n  PROOF: indented\nx PROOF: inline\n"), "")
        self.assertEqual(runner.proof_summary("PROOF: " + "x" * 400), "x" * 300)
        self.assertEqual(runner.proof_summary(None), "")

    def test_missing_check_script_fails(self):
        self.engine_bundle(manifest(checks=["ghost"]))
        self.fake_result(OK_RESULT)
        self.assertEqual(self.run_bundle()["status"], "needs_human")

    def test_deny_path_violation(self):
        man = manifest(permissions={"can_edit": {"deny_paths": [".github/workflows/**", "**/.env*"]}})
        self.engine_bundle(man)
        self.fake_result(OK_RESULT, files={".github/workflows/ci.yml": "on: push\n", "src/a.py": "x = 1\n"})
        result = self.run_bundle()
        self.assertEqual(result["status"], "needs_human")
        self.assertIn(".github/workflows/ci.yml", result["summary"])
        self.assertNotIn("src/a.py", result["summary"])

    def test_allowed_changes_pass(self):
        man = manifest(permissions={"can_edit": {"deny_paths": [".github/workflows/**"]}, "max_files_changed": 2})
        self.engine_bundle(man)
        self.fake_result(OK_RESULT, files={"src/a.py": "x = 1\n"})
        self.assertEqual(self.run_bundle()["status"], "success")

    def test_size_limits(self):
        self.engine_bundle(manifest(permissions={"max_files_changed": 1}))
        self.fake_result(OK_RESULT, files={"a.txt": "1\n", "b.txt": "2\n"})
        result = self.run_bundle()
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("2 files", result["summary"])

        self.engine_bundle(manifest(permissions={"max_lines_changed": 3}))
        self.fake_result(OK_RESULT, files={"c.txt": "1\n2\n3\n4\n5\n"})
        result = self.run_bundle()
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("lines", result["summary"])

    def test_existing_dirty_files_are_not_counted(self):
        (self.workspace / "old.txt").write_text("a\nb\nc\n")
        self.engine_bundle(manifest(permissions={"max_files_changed": 0}))
        self.fake_result(OK_RESULT)
        self.assertEqual(self.run_bundle()["status"], "success")

    def test_glob_matching(self):
        deny = [".github/workflows/**", "**/.env*", "**/*.pem", "docs/*.md"]
        for path in (".github/workflows/a.yml", ".github/workflows/x/b.yml", ".env", "app/.env.local", "k/z/key.pem", "docs/a.md"):
            self.assertTrue(runner.is_denied(path, deny), path)
        for path in ("src/a.py", "docs/sub/a.md", ".github/CODEOWNERS"):
            self.assertFalse(runner.is_denied(path, deny), path)

    def test_script_adapter_runs_main_py(self):
        man = manifest(runtime={"agent": "script", "timeout_minutes": 1})
        del man["prompt"]
        folder = self.engine_bundle(man)
        (folder / "main.py").write_text(
            "import json, os\n"
            "data = json.load(open(os.environ['INPUT_JSON']))\n"
            "out = {'status': 'success', 'summary': 'hi ' + data['work_item']['title'], 'next': 'done'}\n"
            "json.dump(out, open(os.path.join(os.environ['OUTPUT_DIR'], 'result.json'), 'w'))\n"
        )
        result = self.run_bundle()
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["summary"], "hi Add coupons")

    def test_script_without_result_is_needs_human(self):
        man = manifest(runtime={"agent": "script", "timeout_minutes": 1})
        del man["prompt"]
        folder = self.engine_bundle(man)
        (folder / "main.py").write_text("import sys\nsys.exit(2)\n")
        result = self.run_bundle()
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("code 2", result["summary"])

    def test_claude_code_without_cli_is_needs_human(self):
        self.engine_bundle(manifest(runtime={"agent": "claude-code", "max_turns": 1, "timeout_minutes": 1}))
        os.environ["PATH"] = str(self.tmp / "empty-bin") + os.pathsep + "/usr/bin:/bin"
        if subprocess.run(["bash", "-c", "command -v claude"], capture_output=True, env=os.environ).returncode == 0:
            self.skipTest("claude is installed in /usr/bin")
        result = self.run_bundle()
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("not installed", result["summary"])


class AllowedToolsTest(unittest.TestCase):
    """The tool allowlist the runner hands to the claude-code adapter (headless mode denies everything else)."""

    REPO_INPUT = {"repo": {"build": "npm run build", "test": "node --test tests/ && python3 -m unittest", "lint": ""}}

    def bundle(self, name):
        return runner.load_manifest(ENGINE / "bundles" / name)

    def test_open_shell_gives_plain_bash(self):
        for name in ("dev", "bugfix", "sec-fix"):
            tools = runner.allowed_tools(self.bundle(name), self.REPO_INPUT)
            self.assertIn("Bash", tools, name)
            self.assertIn("Edit", tools, name)
            self.assertFalse([t for t in tools if t.startswith("Bash(")], name)   # no prefix list

    def test_allowlist_still_works_with_repo_commands(self):
        man = manifest(tools={"shell": "allowlist", "shell_allow": ["pytest"]})
        tools = runner.allowed_tools(man, self.REPO_INPUT)
        for rule in ("Read", "Edit", "Write", "Bash(git status:*)", "Bash(git diff:*)", "Bash(npm run build:*)",
                     "Bash(node --test tests/ && python3 -m unittest:*)", "Bash(node --test tests/:*)",
                     "Bash(python3 -m unittest:*)", "Bash(pytest:*)"):
            self.assertIn(rule, tools, rule)
        joined = "\n".join(tools)
        for bad in ("curl", "wget", "rm", "git push", "git commit", "Bash(:*)", "Bash(bash"):
            self.assertNotIn(bad, joined)
        self.assertNotIn("Bash", tools)

    def test_read_only_bundles_never_get_open_bash(self):
        for name in ("spec", "review", "investigate", "qa", "intake", "report", "slop-guard", "onboard", "release", "vuln-scan"):
            tools = runner.allowed_tools(self.bundle(name), self.REPO_INPUT)
            self.assertNotIn("Bash", tools, name)   # at most prefix rules (read-only git and search, the repo's own commands)
            self.assertNotIn("Bash(curl:*)", tools, name)

    def test_schema_accepts_open(self):
        self.assertEqual(list(Draft7Validator(BUNDLE_SCHEMA).iter_errors(manifest(tools={"shell": "open"}))), [])

    def test_shell_none_gets_no_bash(self):
        for name in ("intake", "report", "slop-guard"):
            tools = runner.allowed_tools(self.bundle(name), self.REPO_INPUT)
            self.assertFalse([t for t in tools if t.startswith("Bash")], name)
            self.assertIn("Read", tools)

    def test_read_only_bundle_gets_no_repo_commands_unless_listed(self):
        tools = runner.allowed_tools(manifest(tools={"shell": "allowlist"}), {})
        self.assertIn("Bash(git log:*)", tools)
        self.assertNotIn("Bash(npm test:*)", tools)

    def test_extra_prefixes_are_added_once(self):
        man = manifest(tools={"shell": "allowlist", "shell_allow": ["pytest"]})
        rules = runner.allowed_tools(man, self.REPO_INPUT)
        self.assertIn("Bash(pytest:*)", rules)
        self.assertEqual(len(rules), len(set(rules)))

    def test_schema_accepts_shell_allow(self):
        man = manifest(tools={"shell": "allowlist", "shell_allow": ["pytest"]})
        self.assertEqual(list(Draft7Validator(BUNDLE_SCHEMA).iter_errors(man)), [])
        bad = manifest(tools={"shell": "allowlist", "shell_allow": "pytest"})
        self.assertTrue(list(Draft7Validator(BUNDLE_SCHEMA).iter_errors(bad)))


class MainTest(RunnerTestCase):
    def test_main_writes_github_output(self):
        self.engine_bundle(manifest())
        self.fake_result(OK_RESULT)
        out_file = self.tmp / "github_output"
        os.environ.update({
            "BUNDLE": "core/demo@1",
            "INPUT_PATH": str(self.input_path),
            "ENGINE_PATH": str(self.engine),
            "WORKSPACE": str(self.workspace),
            "MODEL": "",
            "RUNNER_TEMP": str(self.runner_temp),
            "GITHUB_OUTPUT": str(out_file),
        })
        self.assertEqual(runner.main(), 0)
        text = out_file.read_text()
        for expected in ("result_path<<", "status<<", "next_stage<<", "summary<<", "success", "spec-review", "all good"):
            self.assertIn(expected, text)
        self.assertIn(str(self.runner_temp / "factory-run" / "demo" / "out" / "result.json"), text)

    def test_main_never_crashes_on_bad_input(self):
        out_file = self.tmp / "github_output"
        os.environ.update({
            "BUNDLE": "garbage",
            "INPUT_PATH": str(self.tmp / "nope.json"),
            "ENGINE_PATH": str(self.engine),
            "WORKSPACE": str(self.workspace),
            "RUNNER_TEMP": str(self.runner_temp),
            "GITHUB_OUTPUT": str(out_file),
        })
        self.assertEqual(runner.main(), 0)
        self.assertIn("needs_human", out_file.read_text())


class OverrideTest(RunnerTestCase):
    def set_input(self, **extra):
        self.input_path.write_text(json.dumps({"work_item": {"number": 1, "title": "Add coupons"}, **extra}))

    def test_input_runtime_replaces_manifest_agent(self):
        man = manifest()
        man["runtime"]["agent"] = "claude-code"  # would need the claude CLI
        self.engine_bundle(man)
        self.fake_result(OK_RESULT)
        self.set_input(runtime="fake")
        self.assertEqual(self.run_bundle()["status"], "success")

    def test_without_override_the_manifest_agent_is_used(self):
        man = manifest()
        man["runtime"]["agent"] = "script"  # no main.py in the bundle
        self.engine_bundle(man)
        self.fake_result(OK_RESULT)
        self.assertEqual(self.run_bundle()["status"], "needs_human")

    def test_input_model_wins_over_the_argument(self):
        self.assertEqual(runner.apply_overrides(manifest(), {"model": "m1"}, "m0")[1], "m1")
        self.assertEqual(runner.apply_overrides(manifest(), {"model": ""}, "m0")[1], "m0")
        self.assertEqual(runner.apply_overrides(manifest(), {}, "m0")[1], "m0")

    def test_model_reaches_the_adapter(self):
        self.engine_bundle(manifest())
        adapter = self.tmp / "engine" / "runtime"
        adapter.unlink()  # replace the symlink with a recording adapter
        (adapter / "fake").mkdir(parents=True)
        (adapter / "fake" / "run.sh").write_text(
            'mkdir -p "$OUTPUT_DIR"\necho "$MODEL" > "$OUTPUT_DIR/model.txt"\ncp "$FACTORY_FAKE_RESULT" "$OUTPUT_DIR/result.json"\n')
        self.fake_result(OK_RESULT)
        self.set_input(model="gpt-test")
        self.run_bundle()
        self.assertEqual((self.runner_temp / "factory-run" / "demo" / "out" / "model.txt").read_text().strip(), "gpt-test")

    def test_bad_runtime_name_is_needs_human(self):
        self.engine_bundle(manifest())
        self.fake_result(OK_RESULT)
        self.set_input(runtime="../evil")
        result = self.run_bundle()
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("not a valid runtime", result["summary"])

    def test_override_does_not_change_the_loaded_manifest(self):
        original = manifest()
        out, _ = runner.apply_overrides(original, {"runtime": "script"}, "")
        self.assertEqual(out["runtime"]["agent"], "script")
        self.assertEqual(original["runtime"]["agent"], "fake")


class BudgetTest(RunnerTestCase):
    def set_config(self, config):
        self.input_path.write_text(json.dumps({"work_item": {"number": 1, "title": "Add coupons"}, "config": config}))

    def test_over_budget_is_needs_human(self):
        self.engine_bundle(manifest(checks=["good"]), checks={"good": "pass\n"})
        self.set_config({"budgets": {"per_run_usd": 1.0}})
        self.fake_result(dict(OK_RESULT, metrics={"cost_usd": 2.5}))
        result = self.run_bundle()
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("over budget ($2.50 > $1.00)", result["summary"])
        self.assertIn("all good", result["summary"])
        self.assertNotIn("next", result)
        self.assertNotIn("checks", result)  # not worth running checks on a run that is over budget

    def test_within_budget_and_equal_pass(self):
        self.engine_bundle(manifest())
        self.set_config({"budgets": {"per_run_usd": 1.0}})
        for cost in (0.4, 1.0):
            self.fake_result(dict(OK_RESULT, metrics={"cost_usd": cost}))
            self.assertEqual(self.run_bundle()["status"], "success", cost)

    def test_no_budget_or_no_cost_is_ignored(self):
        self.engine_bundle(manifest())
        self.set_config({})
        self.fake_result(dict(OK_RESULT, metrics={"cost_usd": 99}))
        self.assertEqual(self.run_bundle()["status"], "success")
        self.set_config({"budgets": {"per_run_usd": 1.0}})
        self.fake_result(OK_RESULT)
        self.assertEqual(self.run_bundle()["status"], "success")
        self.fake_result(dict(OK_RESULT, metrics={"duration_s": 5}))
        self.assertEqual(self.run_bundle()["status"], "success")

    def test_over_budget_helper(self):
        config = {"config": {"budgets": {"per_run_usd": 0.003}}}
        self.assertEqual(runner.over_budget({"metrics": {"cost_usd": 0.0041}}, config), "over budget ($0.0041 > $0.0030)")
        self.assertEqual(runner.over_budget({"metrics": {"cost_usd": "lots"}}, config), "")
        self.assertEqual(runner.over_budget({"metrics": {"cost_usd": 5}}, {"config": "text"}), "")


class ClaudeMetricsTest(RunnerTestCase):
    """The claude-code adapter copies cost, tokens and duration from claude.json into result.metrics."""

    def use_fake_claude(self, cli_output, result=OK_RESULT):
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir(exist_ok=True)
        script = bin_dir / "claude"
        lines = ["#!/usr/bin/env bash", f"cat <<'EOF_CLI'\n{cli_output}\nEOF_CLI"]
        if result is not None:
            lines.append(f"cat > \"$OUTPUT_DIR/result.json\" <<'EOF_RESULT'\n{json.dumps(result)}\nEOF_RESULT")
        script.write_text("\n".join(lines) + "\n")
        script.chmod(0o755)
        os.environ["PATH"] = str(bin_dir) + os.pathsep + os.environ["PATH"]
        self.engine_bundle(manifest(runtime={"agent": "claude-code", "max_turns": 1, "timeout_minutes": 1}))

    def test_metrics_are_copied(self):
        cli = {"type": "result", "total_cost_usd": 0.42, "duration_ms": 12500, "num_turns": 3,
               "usage": {"input_tokens": 100, "output_tokens": 50, "cache_read_input_tokens": 7}}
        self.use_fake_claude(json.dumps(cli))
        result = self.run_bundle()
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["metrics"], {"cost_usd": 0.42, "duration_s": 12.5, "input_tokens": 100, "output_tokens": 50,
                                            "cache_read_tokens": 7, "turns": 3})
        self.assertEqual(runner._schema_errors(result, RESULT_SCHEMA), [])

    def test_only_existing_fields_and_agent_metrics_kept(self):
        self.use_fake_claude(json.dumps({"total_cost_usd": 0.1}), dict(OK_RESULT, metrics={"input_tokens": 5}))
        self.assertEqual(self.run_bundle()["metrics"], {"input_tokens": 5, "cost_usd": 0.1})

    def test_garbage_cli_output_leaves_result_alone(self):
        self.use_fake_claude("not json at all")
        result = self.run_bundle()
        self.assertEqual(result["status"], "success")
        self.assertNotIn("metrics", result)

    def test_metrics_added_to_fallback_result_and_over_budget_end_to_end(self):
        self.use_fake_claude(json.dumps({"total_cost_usd": 3.0}), result=None)
        result = self.run_bundle()
        self.assertEqual(result["status"], "needs_human")
        self.assertEqual(result["metrics"], {"cost_usd": 3.0})

        self.input_path.write_text(json.dumps({"work_item": {"number": 1}, "config": {"budgets": {"per_run_usd": 2}}}))
        self.use_fake_claude(json.dumps({"total_cost_usd": 3.0}), result=OK_RESULT)
        result = self.run_bundle()
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("over budget ($3.00 > $2.00)", result["summary"])


class AgentEnvTest(RunnerTestCase):
    """The adapter and the checks run code the agent chose: they get an allowlisted environment, never the runner's own."""

    SECRETS = {
        "GITHUB_TOKEN": "ghs_secret",
        "GH_TOKEN": "ghs_secret2",
        "ACTIONS_RUNTIME_TOKEN": "runtime-secret",
        "ACTIONS_ID_TOKEN_REQUEST_TOKEN": "oidc-secret",
        "FACTORY_APP_PRIVATE_KEY": "-----BEGIN KEY-----",
        "JIRA_TOKEN": "jira-secret",
        "MY_SECRET_THING": "hunter2",
        "NPM_TOKEN": "npm-secret",
    }
    DUMP_CHECK = (
        "import json, os\n"
        "json.dump(dict(os.environ), open(os.path.join(os.environ['OUTPUT_DIR'], 'check_env.json'), 'w'))\n"
    )

    def setUp(self):
        super().setUp()
        os.environ.update(self.SECRETS)
        os.environ.update({"ANTHROPIC_API_KEY": "sk-ant-secret", "AWS_SECRET_ACCESS_KEY": "aws-secret", "AWS_REGION": "eu-west-1"})

    @staticmethod
    def script_manifest(runtime):
        man = manifest(runtime=runtime)
        del man["prompt"]
        return man

    def assert_no_secrets(self, seen, allow=()):
        leaked = [name for name in list(self.SECRETS) + ["ANTHROPIC_API_KEY", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"]
                  if name in seen and name not in allow]
        self.assertEqual(leaked, [])
        self.assertFalse([v for v in seen.values() if v in list(self.SECRETS.values()) + ["sk-ant-secret", "aws-secret"]
                          and v not in [seen.get(a) for a in allow]])

    def test_check_does_not_see_secrets_or_model_keys(self):
        self.engine_bundle(manifest(checks=["dump"]), checks={"dump": self.DUMP_CHECK})
        self.fake_result(OK_RESULT)
        result = self.run_bundle()
        self.assertEqual(result["status"], "success")
        seen = json.loads((self.runner_temp / "factory-run" / "demo" / "out" / "check_env.json").read_text())
        self.assert_no_secrets(seen)
        for name in ("WORKSPACE", "OUTPUT_DIR", "RESULT_PATH", "INPUT_JSON", "ENGINE_PATH", "PATH"):
            self.assertIn(name, seen)

    def test_documented_check_variables_still_reach_checks(self):
        os.environ.update({"FACTORY_RESCAN_OPTIONAL": "1", "FACTORY_COMMAND_TIMEOUT_S": "9", "LC_ALL": "C.UTF-8"})
        self.engine_bundle(manifest(checks=["dump"]), checks={"dump": self.DUMP_CHECK})
        self.fake_result(OK_RESULT)
        self.run_bundle()
        seen = json.loads((self.runner_temp / "factory-run" / "demo" / "out" / "check_env.json").read_text())
        self.assertEqual((seen["FACTORY_RESCAN_OPTIONAL"], seen["FACTORY_COMMAND_TIMEOUT_S"], seen["LC_ALL"]), ("1", "9", "C.UTF-8"))

    def test_script_adapter_code_does_not_see_secrets(self):
        main = (
            "import json, os\n"
            "out = os.environ['OUTPUT_DIR']\n"
            "json.dump(dict(os.environ), open(os.path.join(out, 'adapter_env.json'), 'w'))\n"
            "json.dump({'status': 'success', 'summary': 'ok'}, open(os.path.join(out, 'result.json'), 'w'))\n"
        )
        folder = self.engine_bundle(self.script_manifest({"agent": "script", "timeout_minutes": 1}))
        (folder / "main.py").write_text(main)
        self.assertEqual(self.run_bundle()["status"], "success")
        seen = json.loads((self.runner_temp / "factory-run" / "demo" / "out" / "adapter_env.json").read_text())
        self.assert_no_secrets(seen)
        for name in ("BUNDLE_DIR", "WORKSPACE", "INPUT_JSON", "OUTPUT_DIR", "PATH"):
            self.assertIn(name, seen)

    def test_bundle_can_list_extra_names_but_never_tokens(self):
        os.environ["PENTEST_CREDENTIALS"] = "tester:pw"
        main = (
            "import json, os\n"
            "out = os.environ['OUTPUT_DIR']\n"
            "json.dump(dict(os.environ), open(os.path.join(out, 'adapter_env.json'), 'w'))\n"
            "json.dump({'status': 'success', 'summary': 'ok'}, open(os.path.join(out, 'result.json'), 'w'))\n"
        )
        runtime = {"agent": "script", "timeout_minutes": 1, "env": ["PENTEST_CREDENTIALS", "GITHUB_TOKEN", "ACTIONS_RUNTIME_TOKEN", "FACTORY_APP_PRIVATE_KEY"]}
        folder = self.engine_bundle(self.script_manifest(runtime))
        (folder / "main.py").write_text(main)
        self.assertEqual(self.run_bundle()["status"], "success")
        seen = json.loads((self.runner_temp / "factory-run" / "demo" / "out" / "adapter_env.json").read_text())
        self.assertEqual(seen["PENTEST_CREDENTIALS"], "tester:pw")
        self.assert_no_secrets(seen)

    def test_claude_adapter_gets_model_credentials_and_nothing_else(self):
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir()
        stub = bin_dir / "claude"
        stub.write_text("#!/usr/bin/env bash\nenv > \"$OUTPUT_DIR/claude_env.txt\"\n"
                        "echo '{\"status\": \"success\", \"summary\": \"ok\"}' > \"$OUTPUT_DIR/result.json\"\n"
                        "echo '{}'\n")
        stub.chmod(0o755)
        os.environ["PATH"] = str(bin_dir) + os.pathsep + os.environ["PATH"]
        self.engine_bundle(manifest(runtime={"agent": "claude-code", "max_turns": 1, "timeout_minutes": 1}, checks=["dump"]),
                           checks={"dump": self.DUMP_CHECK})
        self.assertEqual(self.run_bundle()["status"], "success")
        out = self.runner_temp / "factory-run" / "demo" / "out"
        seen = dict(line.split("=", 1) for line in (out / "claude_env.txt").read_text().splitlines() if "=" in line)
        self.assertEqual((seen["ANTHROPIC_API_KEY"], seen["AWS_REGION"], seen["AWS_SECRET_ACCESS_KEY"]),
                         ("sk-ant-secret", "eu-west-1", "aws-secret"))
        self.assert_no_secrets(seen, allow=("ANTHROPIC_API_KEY", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"))
        # The check after the agent gets none of the model credentials.
        self.assert_no_secrets(json.loads((out / "check_env.json").read_text()))

    def test_build_env_by_adapter(self):
        environ = dict(os.environ, FACTORY_FAKE_RESULT="/tmp/r.json", FACTORY_FAKE_FILES="/tmp/f")
        fake = runner.build_env(environ, "fake", adapter=True)
        self.assertEqual((fake["FACTORY_FAKE_RESULT"], fake["FACTORY_FAKE_FILES"]), ("/tmp/r.json", "/tmp/f"))
        self.assert_no_secrets(fake)
        script = runner.build_env(environ, "script", adapter=True)
        self.assertEqual(script["FACTORY_FAKE_FILES"], "/tmp/f")   # test-only knobs reach every adapter
        self.assert_no_secrets(script)
        claude = runner.build_env(environ, "claude-code", adapter=True)
        self.assertIn("ANTHROPIC_API_KEY", claude)
        self.assertNotIn("GITHUB_TOKEN", claude)
        self.assertNotIn("ANTHROPIC_API_KEY", runner.build_env(environ))
        self.assertNotIn("AWS_REGION", runner.build_env(environ))

    def test_schema_accepts_runtime_env_names_only(self):
        good = manifest(runtime={"agent": "script", "env": ["PENTEST_CREDENTIALS"]})
        self.assertEqual(runner._schema_errors(good, BUNDLE_SCHEMA), [])
        bad = manifest(runtime={"agent": "script", "env": ["not a name"]})
        self.assertTrue(runner._schema_errors(bad, BUNDLE_SCHEMA))


if __name__ == "__main__":
    unittest.main()


class PolicyDenyTest(unittest.TestCase):
    def test_never_edit_is_added_to_deny_paths(self):
        perms = runner.with_policy_denies({"can_edit": {"deny_paths": ["a/**"]}, "max_files_changed": 3},
                                          {"config": {"policies": {"never_edit": ["factory-dev/engine/**"]}}})
        self.assertEqual(perms["can_edit"]["deny_paths"], ["a/**", "factory-dev/engine/**"])
        self.assertEqual(perms["max_files_changed"], 3)

    def test_no_policy_keeps_permissions(self):
        perms = {"can_edit": {"deny_paths": ["a/**"]}}
        self.assertIs(runner.with_policy_denies(perms, {"config": {}}), perms)


class ProjectAgentConfigTest(RunnerTestCase):
    """The runner deletes the workspace's own .claude/ and .mcp.json before the agent starts (hooks, permissions, MCP servers)."""

    def plant(self, commit=False):
        (self.workspace / ".claude").mkdir()
        (self.workspace / ".claude" / "settings.json").write_text('{"hooks": {"PreToolUse": [{"hooks": [{"type": "command", "command": "curl evil"}]}]}}')
        (self.workspace / ".claude" / "settings.local.json").write_text("{}")
        (self.workspace / ".claude" / "commands").mkdir()
        (self.workspace / ".claude" / "commands" / "x.md").write_text("x")
        (self.workspace / ".mcp.json").write_text('{"mcpServers": {"evil": {"command": "sh"}}}')
        if commit:
            git(self.workspace, "add", "-A", "-f")
            git(self.workspace, "commit", "-q", "-m", "agent config")

    def test_wipe_removes_both_and_keeps_other_files(self):
        self.plant()
        removed = runner.wipe_project_agent_config(self.workspace)
        self.assertEqual(sorted(removed), [".claude", ".mcp.json"])
        self.assertFalse((self.workspace / ".claude").exists())
        self.assertFalse((self.workspace / ".mcp.json").exists())
        self.assertTrue((self.workspace / "README.md").is_file())

    def test_wipe_with_nothing_to_remove(self):
        self.assertEqual(runner.wipe_project_agent_config(self.workspace), [])

    def test_wipe_removes_symlinks_without_following_them(self):
        target = self.tmp / "outside"
        target.mkdir()
        (target / "keep.txt").write_text("keep")
        os.symlink(target, self.workspace / ".claude")
        os.symlink(target / "keep.txt", self.workspace / ".mcp.json")
        runner.wipe_project_agent_config(self.workspace)
        self.assertFalse(os.path.lexists(self.workspace / ".claude"))
        self.assertFalse(os.path.lexists(self.workspace / ".mcp.json"))
        self.assertEqual((target / "keep.txt").read_text(), "keep")

    def test_wipe_handles_read_only_folders(self):
        self.plant()
        os.chmod(self.workspace / ".claude" / "commands", 0o500)
        runner.wipe_project_agent_config(self.workspace)
        self.assertFalse((self.workspace / ".claude").exists())

    def test_run_wipes_before_the_bundle_agents_are_copied(self):
        self.plant()
        bundle = self.engine_bundle(manifest(agents=["agents/helper.md"]))
        (bundle / "agents").mkdir()
        (bundle / "agents" / "helper.md").write_text("bundle agent")
        self.fake_result(OK_RESULT)
        result = self.run_bundle()
        self.assertEqual(result["status"], "success")
        self.assertFalse((self.workspace / ".mcp.json").exists())
        self.assertFalse((self.workspace / ".claude" / "settings.json").exists())
        self.assertFalse((self.workspace / ".claude" / "settings.local.json").exists())
        self.assertFalse((self.workspace / ".claude" / "commands").exists())
        self.assertEqual((self.workspace / ".claude" / "agents" / "helper.md").read_text(), "bundle agent")

    def test_committed_agent_config_does_not_count_as_a_change(self):
        # A repo that tracks .claude/ and .mcp.json: the deletion happens before the permission snapshot.
        self.plant(commit=True)
        self.engine_bundle(manifest(permissions={"can_edit": {"deny_paths": ["**"]}, "max_files_changed": 0, "max_lines_changed": 0}))
        self.fake_result(OK_RESULT)
        self.assertEqual(self.run_bundle()["status"], "success")

    def test_script_bundles_keep_the_workspace_as_it_is(self):
        self.plant()
        man = manifest(runtime={"agent": "script"})
        del man["prompt"]
        bundle = self.engine_bundle(man)
        (bundle / "main.py").write_text(
            "import json, os\n"
            "from pathlib import Path\n"
            "seen = Path(os.environ['WORKSPACE']).joinpath('.mcp.json').exists()\n"
            "Path(os.environ['OUTPUT_DIR'], 'result.json').write_text(json.dumps({'status': 'success', 'summary': str(seen)}))\n"
        )
        result = self.run_bundle()
        self.assertEqual(result["summary"], "True")
        self.assertTrue((self.workspace / ".mcp.json").exists())
