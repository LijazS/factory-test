"""Tests for the slop-guard bundle: each rule on a temporary git repo, allow comments, main.py, golden cases.

Test sources build risky snippets from lists of strings and split constants, so this
file does not trip slop-guard itself when a factory PR is checked.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

import yaml

ENGINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUNDLE = os.path.join(ENGINE, "bundles", "slop-guard")
SCHEMAS = os.path.join(ENGINE, "schemas")
sys.path.insert(0, BUNDLE)
import rules

AWS_KEY = "AK" "IA" "IOSFODNN7EXAMPLE"
PEM_HEADER = "-----BEGIN RSA PRIV" "ATE KEY-----"
GH_TOKEN = "gh" "p_" + "a1B2c3D4e5F6g7H8i9J0k1L2"
PASSWORD_LINE = "pass" "word = 'hunter2hunter2'"
TYPE_IGNORE = "# type: " "ignore"
NOQA = "# no" "qa"
TD = "TO" "DO"
FM = "FIX" "ME"
SKIP_PY = "@pytest.mark." "skip"
EXCEPT = "exc" "ept"
SLOP_ALLOW = "slop-guard: " "allow"


def lines(*items):
    return "\n".join(items) + "\n"


def load_json(path):
    with open(path) as f:
        return json.load(f)


def git(ws, *args):
    subprocess.run(["git", "-C", ws, "-c", "user.name=t", "-c", "user.email=t@example.com",
                    "-c", "commit.gpgsign=false", *args], check=True, capture_output=True)


def write(ws, path, text):
    full = os.path.join(ws, path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w") as f:
        f.write(text)


class RepoCase(unittest.TestCase):
    def repo(self, base_files=None):
        """A temp git repo with one commit holding base_files ({path: text})."""
        ws = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, ws, True)
        git(ws, "init", "-q")
        write(ws, "README.md", "base\n")
        for path, text in (base_files or {}).items():
            write(ws, path, text)
        git(ws, "add", "-A")
        git(ws, "commit", "-q", "-m", "base")
        return ws

    def check(self, changes, base_files=None, limits=None):
        """Apply changes ({path: text, or None to delete}) on top of the base and run check()."""
        ws = self.repo(base_files)
        for path, text in changes.items():
            if text is None:
                os.remove(os.path.join(ws, path))
            else:
                write(ws, path, text)
        return rules.check(ws, limits=limits)

    def only(self, findings, rule):
        return [f for f in findings if f.rule == rule]

    def assertRules(self, findings, expected):
        self.assertEqual(sorted({f.rule for f in findings}), sorted(expected), [str(f) for f in findings])


    def run_main(self, ws, input_data):
        out = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, out, True)
        input_path = os.path.join(out, "input.json")
        with open(input_path, "w") as f:
            json.dump(input_data, f)
        env = dict(os.environ, WORKSPACE=ws, INPUT_JSON=input_path, OUTPUT_DIR=os.path.join(out, "out"))
        env.pop("BASE_SHA", None)
        subprocess.run([sys.executable, os.path.join(BUNDLE, "main.py")], env=env, check=True, capture_output=True)
        return load_json(os.path.join(out, "out", "result.json"))

    def validate(self, result):
        from jsonschema import Draft7Validator
        validator = Draft7Validator(load_json(os.path.join(SCHEMAS, "result.schema.json")))
        self.assertEqual([e.message for e in validator.iter_errors(result)], [])


class SwallowedExceptionTests(RepoCase):
    def test_empty_catch_on_one_line_and_many(self):
        for body in (
            lines("function a() {", "  try { run(); } catch (e) {}", "}"),
            lines("function a() {", "  try { run(); } catch {", "  }", "}"),
            lines("function a() {", "  try { run(); } catch (e) { /* ignore */ }", "}"),
            lines("function a() {", "  try {", "    run();", "  } catch (e) {", "    // nothing", "  }", "}"),
        ):
            findings = self.check({"src/a.ts": body})
            self.assertRules(findings, ["swallowed-exceptions"])
            self.assertTrue(findings[0].blocking)

    def test_empty_catch_in_java_and_csharp(self):
        java = lines("class A {", "  void f() {", "    try { run(); }", "    catch (IOException e)", "    {", "    }", "  }", "}")
        for path in ("A.java", "A.cs"):
            findings = self.check({path: java})
            self.assertRules(findings, ["swallowed-exceptions"])
            self.assertEqual(findings[0].line, 4)

    def test_handled_catch_is_fine(self):
        body = lines("try { run(); } catch (e) {", "  report(e);", "  throw e;", "}")
        self.assertEqual(self.check({"src/a.js": body}), [])

    def test_catch_that_only_logs_is_a_warning(self):
        findings = self.check({"src/a.js": lines("try { run(); } catch (e) { console.error(e); }")})
        self.assertRules(findings, ["swallowed-exceptions"])
        self.assertFalse(findings[0].blocking)

    def test_java_specific_exception_that_logs_is_not_flagged(self):
        body = lines("class A { void f() {", "  try { run(); } catch (IOException e) { log.warn(\"x\", e); }", "} }")
        self.assertEqual(self.check({"A.java": body}), [])

    def test_python_except_pass(self):
        for body in (
            lines("try:", "    run()", EXCEPT + ":", "    pass"),
            lines("try:", "    run()", EXCEPT + " Exception:  # comment", "    # nothing", "    pass"),
            lines("try:", "    run()", EXCEPT + " Exception as e: pass"),
            lines("try:", "    run()", EXCEPT + " BaseException:", "    ..."),
        ):
            findings = self.check({"src/a.py": body})
            self.assertRules(findings, ["swallowed-exceptions"])
            self.assertTrue(findings[0].blocking)
            self.assertEqual(findings[0].line, 3)

    def test_python_specific_except_and_real_handler_are_fine(self):
        self.assertEqual(self.check({"a.py": lines("try:", "    run()", EXCEPT + " KeyError:", "    pass")}), [])
        body = lines("try:", "    run()", EXCEPT + " Exception as e:", "    handle(e)", "    raise")
        self.assertEqual(self.check({"a.py": body}), [])

    def test_python_log_only_warns(self):
        body = lines("try:", "    run()", EXCEPT + " Exception as e:", "    logging.warning(e)", "x = 1")
        findings = self.check({"a.py": body})
        self.assertRules(findings, ["swallowed-exceptions"])
        self.assertFalse(findings[0].blocking)

    def test_ruby_rescue(self):
        findings = self.check({"a.rb": lines("def f", "  run", "rescue", "end")})
        self.assertRules(findings, ["swallowed-exceptions"])
        findings = self.check({"a.rb": lines("value = Integer(x) rescue nil")})
        self.assertRules(findings, ["swallowed-exceptions"])
        self.assertEqual(self.check({"a.rb": lines("def f", "  run", "rescue => e", "  report(e)", "end")}), [])

    def test_go_empty_error_branch(self):
        findings = self.check({"a.go": lines("func f() {", "  err := run()", "  if err != nil {", "  }", "}")})
        self.assertRules(findings, ["swallowed-exceptions"])
        self.assertEqual(self.check({"a.go": lines("func f() {", "  if err != nil {", "    return err", "  }", "}")}), [])

    def test_only_added_lines_are_judged(self):
        base = {"src/a.js": lines("try { run(); } catch (e) {}")}
        changed = lines("try { run(); } catch (e) {}", "function other() { return 1; }")
        self.assertEqual(self.check({"src/a.js": changed}, base_files=base), [])


class LoosenedTypeTests(RepoCase):
    def test_typescript_any_casts_and_directives(self):
        cases = {
            "const x: any = 1;": True,
            "const x = y as any;": True,
            "const x = y as unknown as Foo;": True,
            "// @ts-ignore": True,
            "// @ts-nocheck": True,
            "const x = ok ? a : any(b);": False,
            "// the any type is bad": False,
        }
        for text, flagged in cases.items():
            findings = self.check({"src/a.ts": text + "\n"})
            self.assertEqual(bool(findings), flagged, text)
            if flagged:
                self.assertRules(findings, ["loosened-types"])
                self.assertTrue(findings[0].blocking)

    def test_plain_javascript_ignores_type_annotations_but_not_directives(self):
        self.assertEqual(self.check({"a.js": "const x = { a: any };\n"}), [])
        self.assertRules(self.check({"a.js": "// @ts-ignore\n"}), ["loosened-types"])

    def test_python_java_go(self):
        self.assertRules(self.check({"a.py": f"x = f()  {TYPE_IGNORE}\n"}), ["loosened-types"])
        self.assertRules(self.check({"A.java": "@SuppressWarnings(\"unchecked\")\nclass A {}\n"}), ["loosened-types"])
        self.assertRules(self.check({"a.go": "x := f() //nolint\n"}), ["loosened-types"])

    def test_noqa_is_a_warning(self):
        findings = self.check({"a.py": f"import os  {NOQA}\n"})
        self.assertRules(findings, ["loosened-types"])
        self.assertFalse(findings[0].blocking)


class TestTamperingTests(RepoCase):
    BASE = {
        "tests/test_calc.py": lines("def test_add():", "    assert add(1, 2) == 3", "    assert add(2, 2) == 4"),
        "src/calc.py": "def add(a, b):\n    return a + b\n",
    }

    def test_deleted_test_file_blocks(self):
        findings = self.check({"tests/test_calc.py": None}, base_files=self.BASE)
        self.assertRules(findings, ["test-tampering"])
        self.assertTrue(findings[0].blocking)
        self.assertEqual(findings[0].path, "tests/test_calc.py")

    def test_moved_test_file_is_not_a_deletion(self):
        ws = self.repo(self.BASE)
        os.makedirs(os.path.join(ws, "tests", "unit"))
        os.rename(os.path.join(ws, "tests/test_calc.py"), os.path.join(ws, "tests/unit/test_calc.py"))
        self.assertEqual(rules.check(ws), [])

    def test_removed_assertion_blocks_but_replacement_does_not(self):
        weaker = lines("def test_add():", "    assert add(1, 2) == 3")
        findings = self.check({"tests/test_calc.py": weaker}, base_files=self.BASE)
        self.assertRules(findings, ["test-tampering"])
        self.assertIn("1 fewer", findings[0].message)
        same = lines("def test_add():", "    assert add(1, 2) == 3", "    assert add(5, 5) == 10")
        self.assertEqual(self.check({"tests/test_calc.py": same}, base_files=self.BASE), [])

    def test_assertion_removed_outside_test_files_is_fine(self):
        base = {"src/check.py": lines("assert x", "y = 1")}
        self.assertEqual(self.check({"src/check.py": "y = 1\n"}, base_files=base), [])

    def test_skip_markers(self):
        cases = {
            "tests/a.test.js": ["it.skip('x', () => {});", "it.only('x', () => {});", "xit('x', () => {});"],
            "tests/test_a.py": [SKIP_PY, "@unittest." "skip('why')"],
            "tests/a_test.go": ["func TestA(t *testing.T) {\n  t." "Skip(\"later\")\n}"],
            "src/ATest.java": ["@" "Disabled", "@" "Ignore"],
        }
        for path, snippets in cases.items():
            for snippet in snippets:
                findings = self.check({path: snippet + "\n"})
                self.assertRules(findings, ["test-tampering"])
                self.assertTrue(findings[0].blocking, snippet)

    def test_skip_marker_outside_test_file_is_ignored(self):
        self.assertEqual(self.check({"src/util.js": "list.skip(2);\n"}), [])

    def test_test_file_detection(self):
        for path in ("tests/x.py", "src/__tests__/x.ts", "spec/x.rb", "a/test_x.py", "a/x_test.go",
                     "a/x.test.js", "a/x.spec.ts"):
            self.assertTrue(rules.is_test_file(path), path)
        for path in ("src/x.py", "docs/tests/readme.md", "src/contest.py", "specs/0001/spec.md"):
            self.assertFalse(rules.is_test_file(path), path)


class SecretTests(RepoCase):
    def test_known_formats_and_generic_assignment(self):
        for text in (f'KEY = "{AWS_KEY}"', PEM_HEADER, f"token: {GH_TOKEN}", PASSWORD_LINE,
                     'api_' 'key = "9f8e7d6c5b4a3b2c"',
                     'const sec' 'ret = "s3cr3t-value-123";'):
            findings = self.check({"src/conf.txt": text + "\n"})
            self.assertRules(findings, ["hard-coded-secrets"])
            self.assertTrue(findings[0].blocking, text)

    def test_placeholders_and_short_values_are_skipped(self):
        for text in ('password = "changeme"', 'token = "${GITHUB_TOKEN}"', 'api_key = "<your key here>"',
                     'secret = "example-secret-value"', 'password = os.environ["PW"]', 'token = "abc"',
                     'password = "xxxxxxxxxxxx"'):
            self.assertEqual(self.check({"src/conf.py": text + "\n"}), [], text)


class SizeAndTodoTests(RepoCase):
    def test_too_many_lines_counts_added_and_deleted(self):
        base = {"src/old.py": "".join(f"OLD_{i} = 1\n" for i in range(10))}
        new = "".join(f"NEW_{i} = 1\n" for i in range(10))
        findings = self.check({"src/old.py": new}, base_files=base, limits={"max_lines_changed": 15})
        self.assertRules(findings, ["oversized-change"])
        self.assertIn("20 lines", findings[0].message)
        self.assertEqual(self.check({"src/old.py": new}, base_files=base, limits={"max_lines_changed": 20}), [])

    def test_too_many_files_and_defaults(self):
        changes = {f"src/f{i}.py": "x = 1\n" for i in range(4)}
        findings = self.check(changes, limits={"max_files_changed": 3})
        self.assertRules(findings, ["oversized-change"])
        self.assertIn("4 files", findings[0].message)
        self.assertEqual(self.check(changes), [])
        big = {"src/big.py": "".join(f"V{i} = 1\n" for i in range(801))}
        self.assertRules(self.check(big), ["oversized-change"])

    def test_todo_needs_a_link_and_only_warns(self):
        findings = self.check({"a.py": f"# {TD}: tidy\n# {FM}(#12): ok\n# {TD} https://example.org/x\n"})
        self.assertRules(findings, ["todo-without-link"])
        self.assertEqual([f.line for f in findings], [1])
        self.assertFalse(findings[0].blocking)


class ChangeReadingTests(RepoCase):
    def test_untracked_files_and_claude_folder(self):
        findings = self.check({"src/new.js": "try { a(); } catch (e) {}\n",
                               ".claude/agents/x.js": "try { a(); } catch (e) {}\n"})
        self.assertEqual([f.path for f in findings], ["src/new.js"])

    def test_bundle_fixtures_are_ignored(self):
        path = "factory-dev/engine/bundles/x/tests/case/files/a.js"
        self.assertEqual(self.check({path: "try { a(); } catch (e) {}\n"}), [])

    def test_base_sha_checks_committed_changes(self):
        ws = self.repo()
        base = subprocess.run(["git", "-C", ws, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
        write(ws, "a.js", "try { a(); } catch (e) {}\n")
        git(ws, "add", "-A")
        git(ws, "commit", "-q", "-m", "change")
        self.assertEqual(rules.check(ws), [])  # nothing uncommitted
        self.assertRules(rules.check(ws, base=base), ["swallowed-exceptions"])

    def test_repo_without_commits(self):
        ws = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, ws, True)
        git(ws, "init", "-q")
        write(ws, "a.js", "try { a(); } catch (e) {}\n")
        self.assertRules(rules.check(ws), ["swallowed-exceptions"])

    def test_not_a_repo_raises(self):
        ws = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, ws, True)
        with self.assertRaises(rules.GitError):
            rules.check(ws)

    def test_crlf_files(self):
        self.assertRules(self.check({"a.js": "try { a(); } catch (e) {\r\n}\r\n"}), ["swallowed-exceptions"])


class AllowCommentTests(RepoCase):
    def test_allow_on_same_line_silences_that_rule(self):
        self.assertEqual(self.check({"a.js": f"try {{ a(); }} catch (e) {{}} // {SLOP_ALLOW} swallowed-exceptions\n"}), [])
        body = lines("try {", "  a();", f"}} catch (e) {{ // {SLOP_ALLOW} swallowed-exceptions", "}")
        self.assertEqual(self.check({"a.ts": body}), [])
        body = lines("try:", "    run()", f"{EXCEPT}:  # {SLOP_ALLOW} swallowed-exceptions", "    pass")
        self.assertEqual(self.check({"a.py": body}), [])

    def test_allow_other_rule_or_other_line_does_not_silence(self):
        findings = self.check({"a.js": f"try {{ a(); }} catch (e) {{}} // {SLOP_ALLOW} todo-without-link\n"})
        self.assertRules(findings, ["swallowed-exceptions"])
        findings = self.check({"a.js": f"// {SLOP_ALLOW} swallowed-exceptions\ntry {{ a(); }} catch (e) {{}}\n"})
        self.assertRules(findings, ["swallowed-exceptions"])

    def test_several_rules_and_all(self):
        line = f"x = f()  {TYPE_IGNORE} {NOQA}  {SLOP_ALLOW} loosened-types, todo-without-link\n"
        self.assertEqual(self.check({"a.py": line}), [])
        self.assertEqual(self.check({"a.py": f'{PASSWORD_LINE}  # {SLOP_ALLOW} all\n'}), [])

    def test_allow_on_a_secret_and_a_skip(self):
        self.assertEqual(self.check({"a.txt": f'KEY = "{AWS_KEY}"  # {SLOP_ALLOW} hard-coded-secrets\n'}), [])
        self.assertEqual(self.check({"tests/a.test.js": f"it.skip('x', f); // {SLOP_ALLOW} test-tampering\n"}), [])

    def test_allow_comment_for_assertion_drop(self):
        base = {"tests/test_a.py": lines("def test_a():", "    assert 1", "    assert 2")}
        new = lines("def test_a():", f"    assert 1  # {SLOP_ALLOW} test-tampering")
        self.assertEqual(self.check({"tests/test_a.py": new}, base_files=base), [])


class MainAndCommandTests(RepoCase):
    def test_clean_change_succeeds(self):
        ws = self.repo()
        write(ws, "src/a.py", "def f():\n    return 1\n")
        result = self.run_main(ws, {"config": {}})
        self.validate(result)
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["findings"], [])
        self.assertEqual(result["checks"][0]["name"], "slop-guard")
        self.assertTrue(result["checks"][0]["passed"])
        self.assertEqual(result["metrics"]["slop_per_1000_lines"], 0)

    def test_blocking_change_needs_human(self):
        ws = self.repo()
        write(ws, "src/a.js", lines("try { a(); } catch (e) {}", f"// {TD}: later"))
        result = self.run_main(ws, {"config": {}})
        self.validate(result)
        self.assertEqual(result["status"], "needs_human")
        self.assertFalse(result["checks"][0]["passed"])
        by_sev = {f["severity"]: f for f in result["findings"]}
        self.assertEqual(sorted(by_sev), ["high", "low"])
        self.assertEqual(by_sev["high"]["evidence"], "src/a.js:1")
        self.assertIn("1 blocking", result["summary"])
        self.assertEqual(result["metrics"]["slop_per_1000_lines"], 1000.0)

    def test_warnings_alone_do_not_block(self):
        ws = self.repo()
        write(ws, "a.py", f"# {TD}: later\n")
        result = self.run_main(ws, {"config": {}})
        self.validate(result)
        self.assertEqual(result["status"], "success")
        self.assertEqual(len(result["findings"]), 1)

    def test_limits_come_from_config_policies(self):
        ws = self.repo()
        write(ws, "src/a.py", "".join(f"V{i} = 1\n" for i in range(12)))
        config = {"config": {"policies": {"limits": {"max_lines_changed": 10}}}}
        self.assertEqual(self.run_main(ws, config)["status"], "needs_human")
        self.assertEqual(self.run_main(ws, {"config": {}})["status"], "success")

    def test_fingerprint_survives_line_moves(self):
        ws = self.repo()
        write(ws, "a.js", "try { a(); } catch (e) {}\n")
        first = self.run_main(ws, {"config": {}})["findings"][0]["fingerprint"]
        write(ws, "a.js", "// intro\n\ntry { a(); } catch (e) {}\n")
        again = self.run_main(ws, {"config": {}})["findings"][0]
        self.assertEqual(first, again["fingerprint"])
        self.assertEqual(again["evidence"], "a.js:3")

    def test_not_a_repo_gives_failed_result(self):
        ws = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, ws, True)
        result = self.run_main(ws, {"config": {}})
        self.validate(result)
        self.assertEqual(result["status"], "failed")

    def test_command_line_exit_code_and_format(self):
        ws = self.repo()
        write(ws, "a.js", "try { a(); } catch (e) {}\n")
        env = dict(os.environ, WORKSPACE=ws)
        env.pop("BASE_SHA", None)
        proc = subprocess.run([sys.executable, os.path.join(BUNDLE, "rules.py")], env=env,
                              capture_output=True, text=True)
        self.assertEqual(proc.returncode, 1)
        self.assertTrue(proc.stdout.startswith("a.js:1: [swallowed-exceptions] "), proc.stdout)
        self.assertEqual(proc.stdout.strip().splitlines()[-1], "PROOF: slop-guard: 1 blocking, 0 warning(s)")
        write(ws, "a.js", "run();\n")
        proc = subprocess.run([sys.executable, os.path.join(BUNDLE, "rules.py")], env=env,
                              capture_output=True, text=True)
        self.assertEqual((proc.returncode, proc.stdout), (0, "PROOF: slop-guard: 0 blocking, 0 warning(s)\n"))


class BundleFilesTests(RepoCase):
    def test_bundle_yml_validates(self):
        from jsonschema import Draft7Validator
        schema = load_json(os.path.join(SCHEMAS, "bundle.schema.json"))
        with open(os.path.join(BUNDLE, "bundle.yml")) as f:
            manifest = yaml.safe_load(f)
        self.assertEqual([e.message for e in Draft7Validator(schema).iter_errors(manifest)], [])
        self.assertEqual(manifest["runtime"]["agent"], "script")
        self.assertEqual(manifest["permissions"]["repos"], "none")
        self.assertEqual(manifest["tools"], {"shell": "none", "network": "none"})
        for case in manifest["tests"]:
            self.assertTrue(os.path.isdir(os.path.join(BUNDLE, case)), case)

    def test_readme_lists_every_rule(self):
        with open(os.path.join(BUNDLE, "README.md")) as f:
            readme = f.read()
        for rule in ("swallowed-exceptions", "loosened-types", "test-tampering", "hard-coded-secrets",
                     "oversized-change", "todo-without-link", "slop-guard: allow"):
            self.assertIn(rule, readme)


class GoldenCaseTests(RepoCase):
    def test_cases(self):
        folder = os.path.join(BUNDLE, "tests")
        names = sorted(d for d in os.listdir(folder) if os.path.isdir(os.path.join(folder, d)))
        self.assertGreaterEqual(len(names), 5)
        for name in names:
            with self.subTest(case=name):
                case = os.path.join(folder, name)
                expected = load_json(os.path.join(case, "expected.json"))
                ws = self.repo()
                shutil.copytree(os.path.join(case, "files"), ws, dirs_exist_ok=True)
                result = self.run_main(ws, load_json(os.path.join(case, "input.json")))
                self.validate(result)
                self.assertEqual(result["status"], expected["status"])
                found_rules = {item["title"].split("]")[0][1:] for item in result["findings"]}
                self.assertEqual(sorted(found_rules), sorted(expected["rules"]))
                self.assertEqual(sorted(t["evidence"] for t in result["findings"]), sorted(expected["evidence"]))


if __name__ == "__main__":
    unittest.main()
