"""Golden-case tests for the intake and spec bundles."""
import copy
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

import yaml

ENGINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUNDLES = os.path.join(ENGINE, "bundles")
SCHEMAS = os.path.join(ENGINE, "schemas")


def load_json(path):
    with open(path) as f:
        return json.load(f)


def dump_json(path, data):
    with open(path, "w") as f:
        json.dump(data, f)


def read_text(path):
    with open(path) as f:
        return f.read()


def write_text(path, text):
    with open(path, "w") as f:
        f.write(text)


def cases(bundle):
    folder = os.path.join(BUNDLES, bundle, "tests")
    return sorted(d for d in os.listdir(folder) if os.path.isdir(os.path.join(folder, d)))


def schema_validator(name):
    """Validator for schemas/<name>, or None when the file is not there yet."""
    path = os.path.join(SCHEMAS, name)
    if not os.path.exists(path):
        return None
    from jsonschema import Draft7Validator
    return Draft7Validator(load_json(path))


def run_intake(case_dir, out_dir):
    env = dict(os.environ, INPUT_JSON=os.path.join(case_dir, "input.json"), OUTPUT_DIR=out_dir)
    subprocess.run([sys.executable, os.path.join(BUNDLES, "intake", "main.py")], env=env, check=True)
    return load_json(os.path.join(out_dir, "result.json"))


def run_lint(result_path, workspace, input_path):
    env = dict(os.environ, RESULT_PATH=result_path, WORKSPACE=workspace, INPUT_JSON=input_path)
    proc = subprocess.run([sys.executable, os.path.join(BUNDLES, "spec", "checks", "spec_lint.py")],
                          env=env, capture_output=True, text=True)
    return proc.returncode, proc.stdout


class IntakeGoldenTests(unittest.TestCase):
    def test_cases(self):
        names = cases("intake")
        self.assertGreaterEqual(len(names), 6)
        for name in names:
            with self.subTest(case=name):
                case_dir = os.path.join(BUNDLES, "intake", "tests", name)
                expected = load_json(os.path.join(case_dir, "expected.json"))
                with tempfile.TemporaryDirectory() as out:
                    result = run_intake(case_dir, out)
                for key, want in expected.items():
                    if key == "questions_contain":
                        questions = " ".join(result.get("questions", []))
                        for text in want:
                            self.assertIn(text, questions)
                    elif key == "outputs":
                        for k, v in want.items():
                            self.assertEqual(result["outputs"][k], v, k)
                    else:
                        self.assertEqual(result.get(key), want, key)
                if "next" not in expected:
                    self.assertNotIn("next", result)

    def test_form_parsing_and_no_response(self):
        case_dir = os.path.join(BUNDLES, "intake", "tests", "missing-fields")
        with tempfile.TemporaryDirectory() as out:
            fields = run_intake(case_dir, out)["outputs"]["fields"]
        self.assertEqual(fields["acceptance"], "")
        self.assertEqual(fields["app"], "shop")

    def run_sensor_variant(self, change):
        """Runs intake on the sensor-fix case after `change(input)` edited a copy of its input."""
        data = copy.deepcopy(load_json(os.path.join(BUNDLES, "intake", "tests", "sensor-fix", "input.json")))
        change(data)
        with tempfile.TemporaryDirectory() as case_dir, tempfile.TemporaryDirectory() as out:
            dump_json(os.path.join(case_dir, "input.json"), data)
            return run_intake(case_dir, out)

    def test_sensor_issue_skips_missing_fields(self):
        # The body has no form fields; a person's bug issue like that still gets questions.
        result = self.run_sensor_variant(lambda d: None)
        self.assertEqual(result["status"], "success")
        self.assertNotIn("questions", result)
        person = self.run_sensor_variant(lambda d: d["work_item"].update(labels=["type:bug", "app:shop"]))
        self.assertEqual(person["status"], "needs_human")
        self.assertIn("steps to reproduce", " ".join(person["questions"]))

    def test_sensor_app_comes_from_the_app_label(self):
        result = self.run_sensor_variant(lambda d: d["work_item"].update(labels=["type:bug", "source:sensor", "app:billing"]))
        self.assertEqual(result["outputs"]["app"], "billing")
        none = self.run_sensor_variant(lambda d: d["work_item"].update(labels=["type:bug", "source:sensor"]))
        self.assertEqual(none["status"], "needs_human")

    def test_sensor_fix_starts_from_open_prs_up(self):
        def mode(value):
            def change(d):
                d["config"]["apps"][0]["autonomy"] = {"mode": value} if value else {}
            return change
        expected = {"watch": None, "propose": None, "open-prs": "fixing", "pass-on-its-own": "fixing", None: None}
        for value, want in expected.items():
            with self.subTest(mode=value):
                result = self.run_sensor_variant(mode(value))
                self.assertEqual(result["status"], "success")
                self.assertEqual(result.get("next"), want)
                if want is None:
                    self.assertEqual(result["summary"], f"Waiting for a person to start ({value or 'watch'} mode)")

    def test_sensor_vuln_goes_to_fixing_too(self):
        result = self.run_sensor_variant(lambda d: d["work_item"].update(labels=["type:vuln", "source:sensor", "app:shop"]))
        self.assertEqual(result["next"], "fixing")

    def test_pentest_goes_to_fixing_like_vuln(self):
        labels = lambda d: d["work_item"].update(labels=["type:pentest", "source:sensor", "app:shop"])
        result = self.run_sensor_variant(labels)
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["outputs"]["type"], "pentest")
        self.assertEqual(result["next"], "fixing")
        self.assertIn("type:pentest", result["labels"])

        def watch(d):
            labels(d)
            d["config"]["apps"][0]["autonomy"] = {"mode": "watch"}
        stopped = self.run_sensor_variant(watch)
        self.assertNotIn("next", stopped)
        self.assertEqual(stopped["summary"], "Waiting for a person to start (watch mode)")

    def test_result_schema(self):
        validator = schema_validator("result.schema.json")
        if validator is None:
            self.skipTest("schemas/result.schema.json not present yet")
        for name in cases("intake"):
            case_dir = os.path.join(BUNDLES, "intake", "tests", name)
            with tempfile.TemporaryDirectory() as out:
                result = run_intake(case_dir, out)
            self.assertEqual([e.message for e in validator.iter_errors(result)], [], name)


class SpecLintTests(unittest.TestCase):
    def lint_case(self, name, root=None):
        case_dir = root or os.path.join(BUNDLES, "spec", "tests", name)
        return run_lint(os.path.join(case_dir, "fake_result.json"),
                        os.path.join(case_dir, "files"),
                        os.path.join(case_dir, "input.json"))

    def test_golden_cases(self):
        for name in cases("spec"):
            with self.subTest(case=name):
                case_dir = os.path.join(BUNDLES, "spec", "tests", name)
                expected = load_json(os.path.join(case_dir, "expected.json"))
                code, out = self.lint_case(name)
                # The runner turns a failed check into needs_human.
                status = "success" if code == 0 else "needs_human"
                self.assertEqual(status, expected["status"], out)
                last = out.strip().splitlines()[-1]
                self.assertTrue(last.startswith("PROOF: ") if code == 0 else last.startswith("PROOF: FAILED, "), out)

    def test_bad_case_names_the_section(self):
        code, out = self.lint_case("bad-missing-section")
        self.assertEqual(code, 1)
        self.assertIn("Test plan", out)

    def modified_good(self, edit):
        """Copy the good case to a temp folder, apply edit(spec_dir, input_data), return lint result."""
        src = os.path.join(BUNDLES, "spec", "tests", "good")
        with tempfile.TemporaryDirectory() as tmp:
            case = os.path.join(tmp, "case")
            shutil.copytree(src, case)
            spec_dir = os.path.join(case, "files", "specs", "0042-add-coupons")
            edit(spec_dir, os.path.join(case, "input.json"))
            return self.lint_case(None, root=case)

    def test_slice_with_unknown_dependency_fails(self):
        def edit(spec_dir, _):
            path = os.path.join(spec_dir, "slices.json")
            slices = load_json(path)
            slices[0]["depends_on"] = [99]
            dump_json(path, slices)
        code, out = self.modified_good(edit)
        self.assertEqual(code, 1)
        self.assertIn("depends_on 99", out)

    def test_duplicate_ids_and_bad_acceptance_fail(self):
        def edit(spec_dir, _):
            path = os.path.join(spec_dir, "slices.json")
            slices = load_json(path)
            slices[1]["id"] = 1
            slices[2]["acceptance"] = [77]
            dump_json(path, slices)
        code, out = self.modified_good(edit)
        self.assertEqual(code, 1)
        self.assertIn("unique", out)
        self.assertIn("acceptance 77", out)

    def test_acceptance_must_be_numbered(self):
        def edit(spec_dir, _):
            path = os.path.join(spec_dir, "spec.md")
            text = read_text(path)
            for n in "1234":
                text = text.replace(f"\n{n}. ", "\n- ")
            write_text(path, text)
        code, out = self.modified_good(edit)
        self.assertEqual(code, 1)
        self.assertIn("numbered", out)

    def test_tier2_needs_rollback_but_tier1_does_not(self):
        def strip_rollback(spec_dir, _):
            path = os.path.join(spec_dir, "spec.md")
            text = read_text(path).replace("Rollback", "Undo").replace("rollback", "undo")
            write_text(path, text)
        code, out = self.modified_good(strip_rollback)
        self.assertEqual(code, 1)
        self.assertIn("rollback", out)

        def to_tier1(spec_dir, input_path):
            strip_rollback(spec_dir, None)
            data = load_json(input_path)
            data["work_item"]["labels"] = ["type:feature", "tier:1"]
            dump_json(input_path, data)
        code, out = self.modified_good(to_tier1)
        self.assertEqual(code, 0, out)

    def test_criterion_needs_shall_and_example(self):
        def edit(spec_dir, _):
            path = os.path.join(spec_dir, "spec.md")
            text = read_text(path).replace("SHALL lower", "lowers").replace("   Example: SAVE5 applied -> a line", "   Seen: a line")
            write_text(path, text)
        code, out = self.modified_good(edit)
        self.assertEqual(code, 1)
        self.assertIn("Criterion 1 must say", out)
        self.assertIn("Criterion 4 needs one concrete example", out)

    def test_missing_must_not_change_fails(self):
        def edit(spec_dir, _):
            path = os.path.join(spec_dir, "spec.md")
            write_text(path, read_text(path).replace("## Must not change", "## Notes"))
        code, out = self.modified_good(edit)
        self.assertEqual(code, 1)
        self.assertIn("Must not change", out)

    def test_tier1_caps(self):
        def edit(spec_dir, input_path):
            data = load_json(input_path)
            data["work_item"]["labels"] = ["type:feature", "tier:1"]
            dump_json(input_path, data)
            path = os.path.join(spec_dir, "spec.md")
            text = read_text(path)
            extra = "".join(f"{n}. WHEN x{n}, the system SHALL y.\n   Example: a -> b.\n" for n in (5, 6))
            text = text.replace("\n## Out of scope", extra + "\n## Out of scope")
            text = text.replace("Sequence:", "As a shopper, I want a code.\n" + "\n".join(f"line {i}" for i in range(10)) + "\nSequence:")
            write_text(path, text)
        code, out = self.modified_good(edit)
        self.assertEqual(code, 1)
        self.assertIn("6 acceptance criteria", out)
        self.assertIn("Tier 1 Design has", out)
        self.assertIn("user stories", out)

    def test_criterion_must_be_covered_and_in_test_plan(self):
        def edit(spec_dir, _):
            path = os.path.join(spec_dir, "slices.json")
            slices = load_json(path)
            slices[2]["acceptance"] = []
            dump_json(path, slices)
            spec = os.path.join(spec_dir, "spec.md")
            write_text(spec, read_text(spec).replace("(criteria 1 and 4)", "(criterion 1)"))
        code, out = self.modified_good(edit)
        self.assertEqual(code, 1)
        self.assertIn("Criterion 4 is not covered by any slice", out)
        self.assertIn("Test plan does not mention criterion 4", out)

    def test_depends_on_must_be_earlier(self):
        def edit(spec_dir, _):
            path = os.path.join(spec_dir, "slices.json")
            slices = load_json(path)
            slices[0]["depends_on"] = [2]
            dump_json(path, slices)
        code, out = self.modified_good(edit)
        self.assertEqual(code, 1)
        self.assertIn("must be an earlier slice", out)

    def test_needs_human_result_is_skipped(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "result.json")
            dump_json(path, {"status": "needs_human", "summary": "x", "questions": ["q"]})
            code, _ = run_lint(path, tmp, os.path.join(BUNDLES, "spec", "tests", "good", "input.json"))
        self.assertEqual(code, 0)

    def test_spec_dir_outside_workspace_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "result.json")
            dump_json(path, {"status": "success", "summary": "x", "outputs": {"spec_dir": "../etc"}})
            code, out = run_lint(path, tmp, os.path.join(BUNDLES, "spec", "tests", "good", "input.json"))
        self.assertEqual(code, 1)
        self.assertIn("outside", out)

    def test_result_schema(self):
        validator = schema_validator("result.schema.json")
        if validator is None:
            self.skipTest("schemas/result.schema.json not present yet")
        for name in cases("spec"):
            result = load_json(os.path.join(BUNDLES, "spec", "tests", name, "fake_result.json"))
            self.assertEqual([e.message for e in validator.iter_errors(result)], [], name)


class ManifestTests(unittest.TestCase):
    def manifests(self):
        for name in ("intake", "spec"):
            yield name, yaml.safe_load(read_text(os.path.join(BUNDLES, name, "bundle.yml")))

    def test_required_fields_and_files(self):
        for name, m in self.manifests():
            with self.subTest(bundle=name):
                for key in ("name", "version", "stage", "description", "runtime", "inputs", "outputs",
                            "permissions", "tools", "checks", "tests"):
                    self.assertIn(key, m)
                self.assertEqual(m["name"], name)
                base = os.path.join(BUNDLES, name)
                self.assertTrue(os.path.exists(os.path.join(base, "README.md")))
                for rel in m.get("agents", []) + m.get("skills", []) + m["tests"]:
                    self.assertTrue(os.path.exists(os.path.join(base, rel)), rel)
                for check in m["checks"]:
                    self.assertTrue(os.path.exists(os.path.join(base, "checks", check + ".py")), check)

    def test_runtime_kinds(self):
        by_name = dict(self.manifests())
        self.assertEqual(by_name["intake"]["runtime"]["agent"], "script")
        self.assertTrue(os.path.exists(os.path.join(BUNDLES, "intake", "main.py")))
        self.assertEqual(by_name["spec"]["runtime"]["agent"], "claude-code")
        self.assertEqual(by_name["spec"]["runtime"]["model_role"], "planner")
        self.assertEqual(by_name["spec"]["runtime"]["max_turns"], 60)
        self.assertEqual(by_name["spec"]["runtime"]["timeout_minutes"], 30)

    def test_manifest_schema(self):
        validator = schema_validator("bundle.schema.json")
        if validator is None:
            self.skipTest("schemas/bundle.schema.json not present yet")
        for name, m in self.manifests():
            self.assertEqual([e.message for e in validator.iter_errors(copy.deepcopy(m))], [], name)

    def test_prompt_placeholders(self):
        text = read_text(os.path.join(BUNDLES, "spec", "prompt.md"))
        for key in ("work_item", "config", "review_comments"):
            self.assertIn("{{" + key + "}}", text)


if __name__ == "__main__":
    unittest.main()
