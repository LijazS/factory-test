"""agent_artifact.py: what an agent job hands to its publish job is untrusted and gets re-checked (CONTRACTS.md section 7.1)."""
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE / "actions" / "agent-artifact"))

import agent_artifact as aa  # noqa: E402

BUNDLES = ENGINE / "bundles"


def read(path):
    return json.loads(Path(path).read_text())


class ArtifactCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)
        self.workspace = self.tmp / "ws"
        self.workspace.mkdir()
        self.run_out = self.tmp / "run-out"
        self.run_out.mkdir()
        self.artifact = self.tmp / "artifact"
        self.out = self.tmp / "trusted"

    # -- fixtures from the bundles' own tests --
    def spec_fixture(self, spec_dir="specs/0042-add-coupons"):
        good = BUNDLES / "spec" / "tests" / "good"
        shutil.copytree(good / "files", self.workspace, dirs_exist_ok=True)
        shutil.copyfile(good / "fake_result.json", self.run_out / "result.json")
        self.input_file = good / "input.json"
        return read(self.run_out / "result.json")

    def qa_fixture(self):
        good = BUNDLES / "qa" / "tests" / "good"
        shutil.copytree(good / "out_files", self.run_out, dirs_exist_ok=True)
        shutil.copyfile(good / "fake_result.json", self.run_out / "result.json")
        self.input_file = good / "input.json"

    def collect(self, kind):
        aa.collect(kind, self.run_out / "result.json", self.workspace, self.artifact)

    def verify(self, kind, bundle, issue="", input_file=None, overrides=""):
        return aa.verify(kind, self.artifact, self.out, bundle, overrides, str(input_file or getattr(self, "input_file", "")), issue)


class CollectTest(ArtifactCase):
    def test_spec_collects_the_result_and_the_spec_folder(self):
        self.spec_fixture()
        (self.workspace / "elsewhere.txt").write_text("not collected")
        (self.workspace / "specs" / "0042-add-coupons" / "link").symlink_to("/etc/passwd")
        self.collect("spec")
        self.assertTrue((self.artifact / "result.json").is_file())
        self.assertTrue((self.artifact / "files/specs/0042-add-coupons/spec.md").is_file())
        self.assertFalse((self.artifact / "files/specs/0042-add-coupons/link").exists())
        self.assertFalse((self.artifact / "files/elsewhere.txt").exists())

    def test_spec_with_a_bad_spec_dir_collects_no_files(self):
        self.spec_fixture()
        result = read(self.run_out / "result.json")
        result["outputs"]["spec_dir"] = "specs/../.."
        (self.run_out / "result.json").write_text(json.dumps(result))
        self.collect("spec")
        self.assertFalse((self.artifact / "files").exists())

    def test_qa_collects_the_holdout_folder_without_its_prefix(self):
        self.qa_fixture()
        (self.run_out / "claude.json").write_text("{}")
        self.collect("qa")
        self.assertTrue((self.artifact / "files/shop/shop/run.sh").is_file())
        self.assertFalse((self.artifact / "claude.json").exists())

    def test_review_and_investigate_collect_only_the_result(self):
        for kind in ("review", "investigate"):
            with self.subTest(kind=kind):
                (self.run_out / "result.json").write_text('{"status": "failed", "summary": "x"}')
                (self.workspace / "specs").mkdir(exist_ok=True)
                self.collect(kind)
                self.assertEqual(sorted(p.name for p in self.artifact.iterdir()), ["result.json"])

    def test_no_result_gives_an_empty_artifact(self):
        self.collect("review")
        self.assertEqual(list(self.artifact.iterdir()), [])

    def test_oversize_files_are_cut_so_verify_still_sees_them(self):
        self.qa_fixture()
        (self.run_out / "holdout/shop/shop/big.txt").write_bytes(b"x" * (aa.MAX_FILE_BYTES * 2))
        self.collect("qa")
        self.assertEqual((self.artifact / "files/shop/shop/big.txt").stat().st_size, aa.MAX_FILE_BYTES + 1)


class VerifySpecTest(ArtifactCase):
    def good(self):
        self.spec_fixture()
        self.collect("spec")

    def test_good_spec_passes_and_the_checks_run_again(self):
        self.good()
        result = self.verify("spec", "core/spec@1", issue="42")
        self.assertEqual(result["status"], "success", result["summary"])
        self.assertTrue((self.out / "files/specs/0042-add-coupons/spec.md").is_file())
        self.assertEqual([c["name"] for c in result["checks"]], ["spec_lint"])
        self.assertEqual(read(self.out / "result.json"), result)

    def test_checks_the_agent_job_claimed_are_dropped(self):
        self.good()
        data = read(self.artifact / "result.json")
        data["checks"] = [{"name": "made_up", "passed": True, "detail": "trust me", "summary": "all fine"}]
        (self.artifact / "result.json").write_text(json.dumps(data))
        result = self.verify("spec", "core/spec@1")
        self.assertEqual([c["name"] for c in result["checks"]], ["spec_lint"])

    def expect_refused(self, text, issue=""):
        result = self.verify("spec", "core/spec@1", issue=issue)
        self.assertEqual(result["status"], "needs_human")
        self.assertIn(text, result["summary"])
        self.assertFalse((self.out / "files").exists(), "no files may be left to publish")
        return result

    def test_missing_result(self):
        self.good()
        (self.artifact / "result.json").unlink()
        self.expect_refused("no result.json")

    def test_invalid_json_and_schema(self):
        self.good()
        (self.artifact / "result.json").write_text("{nope")
        self.expect_refused("not valid JSON")
        (self.artifact / "result.json").write_text('{"status": "success"}')
        self.expect_refused("invalid")

    def test_oversize_result(self):
        self.good()
        (self.artifact / "result.json").write_text('{"status": "success", "summary": "' + "a" * (aa.MAX_RESULT_BYTES + 1) + '"}')
        self.expect_refused("larger than")

    def test_symlink_result(self):
        self.good()
        (self.artifact / "result.json").unlink()
        (self.artifact / "result.json").symlink_to(self.run_out / "result.json")
        self.expect_refused("not a regular file")

    def test_symlink_inside_files(self):
        self.good()
        (self.artifact / "files/specs/0042-add-coupons/x.md").symlink_to("/etc/hostname")
        self.expect_refused("not a regular file or folder")

    def test_file_outside_the_spec_folder(self):
        self.good()
        (self.artifact / "files/specs/0043-other").mkdir()
        (self.artifact / "files/specs/0043-other/spec.md").write_text("x")
        self.expect_refused("outside the spec folder")

    def test_path_traversal_in_spec_dir(self):
        self.good()
        data = read(self.artifact / "result.json")
        data["outputs"]["spec_dir"] = "specs/0042-x/../../.github"
        (self.artifact / "result.json").write_text(json.dumps(data))
        self.expect_refused("outputs.spec_dir must match")

    def test_spec_dir_of_another_issue(self):
        self.good()
        self.expect_refused("does not belong to issue #43", issue="43")

    def test_denied_path_and_bad_names(self):
        self.good()
        (self.artifact / "files/specs/0042-add-coupons/.env").write_text("SECRET=1")
        self.expect_refused("denied path")
        (self.artifact / "files/specs/0042-add-coupons/.env").unlink()
        (self.artifact / "files/specs/0042-add-coupons/.git").mkdir()
        self.expect_refused("file name not allowed")

    def test_too_many_files(self):
        self.good()
        for i in range(6):
            (self.artifact / f"files/specs/0042-add-coupons/extra{i}.md").write_text("x")
        self.expect_refused("limit is 6")

    def test_company_policy_never_edit_applies(self):
        self.good()
        data = read(self.input_file)
        data["config"]["policies"] = {"never_edit": ["specs/0042-*/slices.json"]}
        policy_input = self.tmp / "policy-input.json"
        policy_input.write_text(json.dumps(data))
        result = self.verify("spec", "core/spec@1", input_file=policy_input)
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("denied path", result["summary"])

    def test_content_check_failure_in_the_publish_job(self):
        self.good()
        (self.artifact / "files/specs/0042-add-coupons/spec.md").write_text("# nothing useful\n")
        result = self.verify("spec", "core/spec@1")
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("spec_lint", result["summary"])
        self.assertFalse((self.out / "files").exists())

    def test_unexpected_top_level_entry_is_ignored_not_published(self):
        self.good()
        (self.artifact / "claude.json").write_text("{}")
        (self.artifact / "evil").mkdir()
        result = self.verify("spec", "core/spec@1")
        self.assertEqual(result["status"], "success", result["summary"])
        self.assertEqual(sorted(p.name for p in self.out.iterdir()), ["files", "result.json"])

    def test_not_success_keeps_the_status_and_publishes_no_files(self):
        self.good()
        (self.artifact / "result.json").write_text(json.dumps({"status": "needs_human", "summary": "unclear", "questions": ["which app?"]}))
        result = self.verify("spec", "core/spec@1")
        self.assertEqual(result["status"], "needs_human")
        self.assertEqual(result["questions"], ["which app?"])
        self.assertFalse((self.out / "files").exists())

    def test_unknown_bundle_is_needs_human(self):
        self.good()
        result = self.verify("spec", "core/nope@1")
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("could not load", result["summary"])


class VerifyOtherKindsTest(ArtifactCase):
    def test_qa_good(self):
        self.qa_fixture()
        self.collect("qa")
        result = self.verify("qa", "core/qa@1")
        self.assertEqual(result["status"], "success", result["summary"])
        self.assertTrue((self.out / "files/shop/shop/run.sh").is_file())
        self.assertEqual([c["name"] for c in result["checks"]], ["holdout_check"])
        self.assertIn("hidden test files", result["checks"][0]["summary"])

    def test_qa_without_run_sh(self):
        self.qa_fixture()
        (self.run_out / "holdout/shop/shop/run.sh").unlink()
        self.collect("qa")
        result = self.verify("qa", "core/qa@1")
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("holdout_check", result["summary"])
        self.assertFalse((self.out / "files").exists())

    def test_qa_without_files(self):
        self.qa_fixture()
        shutil.rmtree(self.run_out / "holdout")
        self.collect("qa")
        result = self.verify("qa", "core/qa@1")
        self.assertEqual(result["status"], "needs_human")

    def test_qa_file_outside_the_app_repo_folder(self):
        self.qa_fixture()
        (self.run_out / "holdout/other").mkdir()
        (self.run_out / "holdout/other/run.sh").write_text("APP_DIR")
        self.collect("qa")
        result = self.verify("qa", "core/qa@1")
        self.assertEqual(result["status"], "needs_human")

    def test_review_good_bad_and_with_files(self):
        good = BUNDLES / "review" / "tests" / "approve"
        shutil.copyfile(good / "fake_result.json", self.run_out / "result.json")
        self.collect("review")
        result = self.verify("review", "core/review@1", input_file=good / "input.json")
        self.assertEqual(result["status"], "success", result["summary"])
        self.assertFalse((self.out / "files").exists() and any((self.out / "files").iterdir()))
        # extra files are refused
        (self.artifact / "files").mkdir()
        (self.artifact / "files/x.txt").write_text("x")
        self.assertEqual(self.verify("review", "core/review@1", input_file=good / "input.json")["status"], "needs_human")
        # a verdict outside the list is refused by the check
        shutil.rmtree(self.artifact / "files")
        data = read(self.artifact / "result.json")
        data["outputs"]["verdict"] = "approve!!"
        (self.artifact / "result.json").write_text(json.dumps(data))
        self.assertEqual(self.verify("review", "core/review@1", input_file=good / "input.json")["status"], "needs_human")

    def test_review_without_an_input_file(self):
        good = BUNDLES / "review" / "tests" / "approve"
        shutil.copyfile(good / "fake_result.json", self.run_out / "result.json")
        self.collect("review")
        self.assertEqual(aa.verify("review", self.artifact, self.out, "core/review@1")["status"], "success")

    def test_investigate_good_unknown_runbook_and_long_text(self):
        good = BUNDLES / "investigate" / "tests" / "good"
        shutil.copyfile(good / "fake_result.json", self.run_out / "result.json")
        self.collect("investigate")
        self.assertEqual(self.verify("investigate", "core/investigate@1", input_file=good / "input.json")["status"], "success")
        data = read(self.artifact / "result.json")
        data["outputs"]["runbooks"] = ["rm-rf"]
        (self.artifact / "result.json").write_text(json.dumps(data))
        result = self.verify("investigate", "core/investigate@1", input_file=good / "input.json")
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("investigate_lint", result["summary"])
        data["outputs"]["runbooks"] = []
        data["outputs"]["analysis"] = "x" * (aa.MAX_OUTPUTS_CHARS + 1)
        (self.artifact / "result.json").write_text(json.dumps(data))
        result = self.verify("investigate", "core/investigate@1", input_file=good / "input.json")
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("longer than", result["summary"])


class MainTest(ArtifactCase):
    def test_cli_writes_github_output_and_never_fails_on_garbage(self):
        out_file = self.tmp / "github_output"
        os.environ["GITHUB_OUTPUT"] = str(out_file)
        self.addCleanup(os.environ.pop, "GITHUB_OUTPUT", None)
        self.artifact.mkdir()
        (self.artifact / "result.json").write_text("garbage")
        code = aa.main(["verify", "--kind", "review", "--artifact", str(self.artifact), "--out", str(self.out), "--bundle", "core/review@1"])
        self.assertEqual(code, 0)
        text = out_file.read_text()
        self.assertIn("status<<", text)
        self.assertIn("needs_human", text)
        self.assertIn(str(self.out / "result.json"), text)
        self.assertEqual(read(self.out / "result.json")["status"], "needs_human")

    def test_cli_collect(self):
        (self.run_out / "result.json").write_text('{"status": "failed", "summary": "x"}')
        code = aa.main(["collect", "--kind", "review", "--result", str(self.run_out / "result.json"),
                        "--workspace", str(self.workspace), "--out", str(self.artifact)])
        self.assertEqual(code, 0)
        self.assertTrue((self.artifact / "result.json").is_file())


if __name__ == "__main__":
    unittest.main()
