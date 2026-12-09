"""runtime/local.py migrate-ci: offline end to end in a temp checkout, overwrite guard, and the agent path with the fake adapter."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
LOCAL = ENGINE / "runtime" / "local.py"
FIXTURE = ENGINE / "tests" / "fixtures" / "migrate" / "realistic"
sys.path.insert(0, str(ENGINE))

from migrate import convert, migration_input  # noqa: E402

PIPELINE = """stages: [build, test]
build:
  stage: build
  script: [make]
test:
  stage: test
  script: [make test]
  retry: 2
"""


def git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout


class LocalCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.repo = Path(self._tmp.name) / "checkout"
        self.repo.mkdir()
        (self.repo / ".gitlab-ci.yml").write_text(PIPELINE)
        git(self.repo, "init", "-q")
        git(self.repo, "config", "user.email", "dev@example.com")
        git(self.repo, "config", "user.name", "dev")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "init")
        self.head = git(self.repo, "rev-parse", "HEAD").strip()

    def local(self, *args, env=None, repo=None):
        e = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
        e.update(env or {})
        return subprocess.run([sys.executable, str(LOCAL), "migrate-ci", "--repo", str(repo or self.repo), *args],
                              capture_output=True, text=True, env=e, timeout=170)


class Offline(LocalCase):
    def test_offline_run_writes_files_and_never_commits(self):
        proc = self.local()
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        for rel in (".github/workflows/ci.yml", "MIGRATION.md", "migration-report.json"):
            self.assertTrue((self.repo / rel).is_file(), rel)
        self.assertEqual(git(self.repo, "rev-parse", "HEAD").strip(), self.head)      # no commit
        status = git(self.repo, "status", "--porcelain")
        self.assertIn("?? .github/", status)
        self.assertEqual(git(self.repo, "log", "--oneline").count("\n"), 1)
        self.assertIn("git push origin", proc.stdout)
        self.assertIn("nothing was committed or pushed", proc.stdout)
        self.assertIn("ok   yaml_valid", proc.stdout)
        self.assertIn("actionlint", proc.stdout)

    def test_no_gitlab_file(self):
        empty = Path(self._tmp.name) / "empty"
        empty.mkdir()
        proc = self.local(repo=empty)
        self.assertEqual(proc.returncode, 2)
        self.assertIn(".gitlab-ci.yml not found", proc.stdout)

    def test_existing_different_output_is_not_overwritten_without_force(self):
        self.assertEqual(self.local().returncode, 0)
        wf = self.repo / ".github/workflows/ci.yml"
        wf.write_text("name: mine\n")
        proc = self.local()
        self.assertEqual(proc.returncode, 2)
        self.assertEqual(wf.read_text(), "name: mine\n")
        self.assertEqual(self.local("--force").returncode, 0)
        self.assertNotEqual(wf.read_text(), "name: mine\n")

    def test_rerun_is_idempotent(self):
        self.assertEqual(self.local().returncode, 0)
        before = (self.repo / "migration-report.json").read_text()
        self.assertEqual(self.local().returncode, 0)
        self.assertEqual((self.repo / "migration-report.json").read_text(), before)

    def test_out_folder_and_templates_and_baseline_from_factory_yml(self):
        (self.repo / "golden.yml").write_text("repo: acme/golden\nref: v1\ntemplates:\n  - kind: make\n    workflow: .github/workflows/make.yml\n    match: {script_contains: make test}\n")
        (self.repo / "factory.yml").write_text("bundles:\n  migrate-ci:\n    use: core/migrate-ci@1\n    templates: golden.yml\n    manual_baseline_minutes: 90\n")
        proc = self.local("--out", "ci-out")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        text = (self.repo / "ci-out" / "ci.yml").read_text()
        self.assertIn("acme/golden/.github/workflows/make.yml@v1", text)
        report = json.loads((self.repo / "migration-report.json").read_text())
        self.assertEqual(report["manual_baseline_minutes"], 90)
        self.assertEqual(report["generated"], ["ci-out/ci.yml"])

    def test_cli_flags_win_over_factory_yml(self):
        (self.repo / "factory.yml").write_text("bundles:\n  migrate-ci:\n    use: core/migrate-ci@1\n    manual_baseline_minutes: 90\n")
        self.assertEqual(self.local("--manual-baseline-minutes", "240").returncode, 0)
        self.assertEqual(json.loads((self.repo / "migration-report.json").read_text())["manual_baseline_minutes"], 240)

    def test_realistic_fixture_runs_offline(self):
        repo = Path(self._tmp.name) / "real"
        shutil.copytree(FIXTURE, repo)
        proc = self.local(repo=repo)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("12 GitLab job(s)", proc.stdout)


class WithAgent(LocalCase):
    def test_agent_step_runs_in_a_copy_and_changes_come_back(self):
        (self.repo / ".claude").mkdir()
        (self.repo / ".claude" / "keep.md").write_text("my own command\n")
        conv = convert(self.repo)
        report = conv.report
        resolutions = [{"item": i["id"], "resolved": True, "resolution": "Checked the Makefile"}
                       for i in report["items"] if i["status"] != "mapped" and i["question"]]
        overlay = Path(self._tmp.name) / "overlay"
        overlay.mkdir()
        (overlay / "migration-resolutions.json").write_text(json.dumps(resolutions))
        mi = migration_input(report)
        fake = Path(self._tmp.name) / "fake.json"
        fake.write_text(json.dumps({"status": "success", "summary": "Resolved the open items.", "next": "code-review",
                                    "outputs": {"slug": "migrate-ci", "pr_body": report["pr_body"], "mapping_summary": mi["mapping_summary"],
                                                "manual_baseline_minutes": 480, "generated": report["generated"]}}))
        proc = self.local("--with-agent", "--runtime", "fake", "--manual-baseline-minutes", "480",
                          env={"FACTORY_FAKE_RESULT": str(fake), "FACTORY_FAKE_FILES": str(overlay)})
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("Agent run: success", proc.stdout)
        self.assertTrue((self.repo / "migration-resolutions.json").is_file())
        self.assertIn("Resolved by the agent", (self.repo / "MIGRATION.md").read_text())
        self.assertEqual((self.repo / ".claude" / "keep.md").read_text(), "my own command\n")   # the runner's wipe hit the copy only
        self.assertEqual(git(self.repo, "rev-parse", "HEAD").strip(), self.head)
        self.assertIn("ok   report_complete", proc.stdout.split("after the agent")[1])

    def test_agent_failure_is_reported_and_exit_is_nonzero(self):
        fake = Path(self._tmp.name) / "fake.json"
        fake.write_text(json.dumps({"status": "success", "summary": "Done.", "outputs": {"pr_body": "nothing", "mapping_summary": {}}}))
        proc = self.local("--with-agent", "--runtime", "fake", env={"FACTORY_FAKE_RESULT": str(fake)})
        self.assertIn("Agent run: needs_human", proc.stdout)
        self.assertIn("FAIL report_complete", proc.stdout.split("after the agent")[1])   # no migration-resolutions.json
        self.assertEqual(proc.returncode, 1)


if __name__ == "__main__":
    unittest.main()
