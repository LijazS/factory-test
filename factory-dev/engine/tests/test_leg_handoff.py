"""The agent -> publish hand-off (CONTRACTS.md section 11, finding N1): export_leg.py packs, verify_leg.py checks.

The artifact comes from a job that ran agent-written code, so every field is untrusted: these tests forge them.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE / "actions" / "bundle-runner"))

import export_leg  # noqa: E402
import verify_leg  # noqa: E402

GIT = ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"]
SHA = "a" * 40
GOOD_RESULT = {"status": "success", "summary": "built it", "outputs": {"slug": "coupons"}}


def git(cwd, *args, **kw):
    return subprocess.run(GIT + list(args), cwd=cwd, check=True, capture_output=True, text=True, **kw).stdout.strip()


def make_repo(root):
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    git(root, "init", "-q", "-b", "main")
    (root / "src").mkdir()
    (root / "src" / "a.txt").write_text("one\ntwo\nthree\n")
    (root / "src" / "gone.txt").write_text("bye\n")
    (root / "run.sh").write_text("#!/bin/sh\necho hi\n")
    (root / "run.sh").chmod(0o755)
    (root / ".github" / "workflows").mkdir(parents=True)
    (root / ".github" / "workflows" / "ci.yml").write_text("name: ci\n")
    (root / ".env.local").write_text("A=1\n")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "init")
    return git(root, "rev-parse", "HEAD")


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.agent = self.root / "agent"        # the agent job's workspace
        self.parent = make_repo(self.agent)
        self.clean = self.root / "clean"        # the publish job's fresh checkout
        subprocess.run(["git", "clone", "-q", str(self.agent), str(self.clean)], check=True, capture_output=True)
        self.leg = self.root / "leg"
        self.out = self.root / "verified"

    def export(self, **extra):
        result = self.root / "result-in.json"
        result.write_text(json.dumps(GOOD_RESULT))
        env = {"PROCEED": "true", "INDEX": "0", "PARENT_SHA": self.parent, "TITLE": "Add coupons", "TYPE": "feature",
               "SLUG": "coupons", "SPEC_DIR": "specs/0001-coupons", "RESULT_PATH": str(result),
               "WORKSPACE": str(self.agent), "RUN_ROOT": str(self.root / "run"), "BUNDLE": "core/dev@1", "PREPARED": "success"}
        env.update(extra)
        return export_leg.export(env, self.leg)

    def apply(self, config=None, overrides="", bundle="core/dev@1", parent=None):
        return verify_leg.apply_leg(self.clean, self.leg / "changes.patch", parent or self.parent, bundle, overrides,
                                    str(ENGINE), config or {})

    def status(self):
        return git(self.clean, "status", "--porcelain", "-uall")


class ExportTests(Base):
    def test_folder_holds_only_the_three_files(self):
        (self.agent / "src" / "a.txt").write_text("one\nTWO\nthree\n")
        (self.agent / ".claude").mkdir()
        (self.agent / ".claude" / "scratch.md").write_text("agent notes")
        (self.agent / ".mcp.json").write_text("{}")
        (self.agent / ".factory-spec").mkdir()
        (self.agent / ".factory-spec" / "spec.md").write_text("read-only spec copy")
        leg = self.export()
        self.assertEqual(sorted(p.name for p in self.leg.iterdir()), ["changes.patch", "leg.json", "result.json"])
        self.assertTrue(leg["has_result"] and leg["has_patch"])
        patch = (self.leg / "changes.patch").read_text()
        self.assertIn("src/a.txt", patch)
        self.assertNotIn(".claude", patch)
        self.assertNotIn(".mcp.json", patch)
        self.assertNotIn(".factory-spec", patch)

    def test_a_stopped_leg_has_no_result_or_patch(self):
        self.export(PROCEED="false", STOP_MESSAGE="not merged", STOP_STAGE="spec-review", RESULT_PATH="")
        self.assertEqual(sorted(p.name for p in self.leg.iterdir()), ["leg.json"])

    def test_bundle_info_comes_from_the_run_input(self):
        run = self.root / "run" / "dev"
        run.mkdir(parents=True)
        (run / "input.json").write_text(json.dumps({"bundle": {"name": "dev", "version": "1.0.0", "runtime": "claude-code", "model": "m"}, "config": {"secret": "x"}}))
        leg = self.export()
        self.assertEqual(leg["bundle"]["name"], "dev")
        self.assertNotIn("secret", json.dumps(leg))


class RoundTripTests(Base):
    def test_patch_applies_to_a_clean_checkout_and_matches_the_agent_workspace(self):
        (self.agent / "src" / "a.txt").write_text("one\nTWO\nthree\n")
        (self.agent / "src" / "new.txt").write_text("new\n")
        (self.agent / "src" / "gone.txt").unlink()
        (self.agent / "run.sh").chmod(0o644)
        (self.agent / "blob.bin").write_bytes(bytes(range(256)) * 20)
        self.export()
        self.assertEqual(self.apply(), [])
        self.assertEqual(git(self.clean, "rev-parse", "HEAD"), self.parent)
        self.assertEqual((self.clean / "src" / "a.txt").read_text(), "one\nTWO\nthree\n")
        self.assertFalse((self.clean / "src" / "gone.txt").exists())
        self.assertEqual((self.clean / "blob.bin").read_bytes(), bytes(range(256)) * 20)
        self.assertFalse(os.access(self.clean / "run.sh", os.X_OK))
        status = self.status()
        for path in ("src/a.txt", "src/new.txt", "src/gone.txt", "blob.bin", "run.sh"):
            self.assertIn(path, status)

    def test_applies_on_top_of_a_branch_that_moved_on(self):
        (self.agent / "src" / "a.txt").write_text("one\nTWO\nthree\n")
        self.export()
        (self.clean / "other.txt").write_text("later\n")
        git(self.clean, "add", "-A")
        git(self.clean, "commit", "-q", "-m", "later")        # HEAD is now past PARENT_SHA
        self.assertEqual(self.apply(), [])
        self.assertEqual(git(self.clean, "rev-parse", "HEAD"), self.parent)

    def test_a_parent_outside_the_branch_history_is_refused(self):
        (self.agent / "src" / "a.txt").write_text("changed\n")
        self.export()
        git(self.clean, "checkout", "-q", "--orphan", "other")
        git(self.clean, "commit", "-q", "--allow-empty", "-m", "unrelated")
        git(self.clean, "branch", "-f", "main", "HEAD")
        self.assertTrue(any("history" in p for p in self.apply()))

    def test_an_unknown_parent_is_refused(self):
        (self.agent / "src" / "a.txt").write_text("changed\n")
        self.export()
        self.assertTrue(any("not a commit" in p for p in self.apply(parent=SHA)))
        self.assertTrue(any("40-character" in p for p in self.apply(parent="main")))


class PublishJsTests(Base):
    """What verify_leg leaves behind is exactly what publish.js (code-pr) reads: the clean checkout at PARENT_SHA plus the staged patch."""

    def test_publish_collects_the_applied_changes(self):
        (self.agent / "src" / "a.txt").write_text("one\nTWO\nthree\n")
        (self.agent / "src" / "new.txt").write_text("new\n")
        (self.agent / "src" / "gone.txt").unlink()
        (self.agent / "run.sh").chmod(0o644)
        (self.agent / "x.sh").write_text("#!/bin/sh\n")
        (self.agent / "x.sh").chmod(0o755)
        self.export()
        self.assertEqual(self.apply(), [])
        script = ("const p = require(process.argv[1]);"
                  "const c = p.collectChanges(process.argv[2], process.argv[3]);"
                  "console.log(JSON.stringify(c.map((x) => [x.path, x.deleted === true, x.mode || ''])));")
        out = subprocess.run(["node", "-e", script, str(ENGINE / "actions" / "publish" / "publish.js"), str(self.clean), self.parent],
                             capture_output=True, text=True, check=True).stdout
        self.assertEqual(json.loads(out), [["run.sh", False, "100644"], ["src/a.txt", False, "100644"], ["src/gone.txt", True, ""],
                                           ["src/new.txt", False, "100644"], ["x.sh", False, "100755"]])


class LimitTests(Base):
    def test_deny_paths_of_the_bundle_are_enforced_again(self):
        (self.agent / ".github" / "workflows" / "ci.yml").write_text("name: pwned\n")
        self.export()
        problems = self.apply()
        self.assertTrue(any("denied path" in p and ".github/workflows/ci.yml" in p for p in problems), problems)

    def test_env_files_are_denied_too(self):
        (self.agent / ".env.local").write_text("A=2\n")
        self.export()
        self.assertTrue(any("denied path" in p for p in self.apply()))

    def test_never_edit_policy_of_the_factory_config_is_enforced(self):
        (self.agent / "src" / "a.txt").write_text("changed\n")
        self.export()
        problems = self.apply(config={"policies": {"never_edit": ["src/**"]}})
        self.assertTrue(any("denied path" in p for p in problems), problems)

    def test_size_limits_come_from_the_trusted_bundle_not_the_artifact(self):
        for n in range(3):
            (self.agent / f"f{n}.txt").write_text("x\n")
        self.export()
        override = self.root / "overrides" / "dev"
        override.mkdir(parents=True)
        manifest = yaml.safe_load((ENGINE / "bundles" / "dev" / "bundle.yml").read_text())
        manifest["permissions"]["max_files_changed"] = 2
        (override / "bundle.yml").write_text(yaml.safe_dump(manifest))
        problems = self.apply(overrides=str(self.root / "overrides"))
        self.assertTrue(any("limit is 2" in p for p in problems), problems)

    def test_line_limit(self):
        (self.agent / "big.txt").write_text("line\n" * 900)
        self.export()
        self.assertTrue(any("lines" in p for p in self.apply()))

    def test_cmd_apply_turns_a_violation_into_needs_human(self):
        (self.agent / ".github" / "workflows" / "ci.yml").write_text("name: pwned\n")
        self.export()
        shutil_result = self.root / "verified" / "result.json"
        shutil_result.parent.mkdir()
        shutil_result.write_text(json.dumps(GOOD_RESULT))
        env = {"WORKSPACE": str(self.clean), "LEG_DIR": str(self.leg), "PARENT_SHA": self.parent, "BUNDLE": "core/dev@1",
               "ENGINE_PATH": str(ENGINE), "CONFIG_JSON": "{}", "RESULT_PATH": str(shutil_result),
               "GITHUB_OUTPUT": str(self.root / "gh-out")}
        verify_leg.cmd_apply(env)
        result = json.loads(shutil_result.read_text())
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("denied path", result["summary"])
        self.assertIn("status<<", (self.root / "gh-out").read_text())


class SpecFileTests(Base):
    """B7: a build or fix patch may change only the `status` values of slices.json; spec.md never."""
    SLICES = [{"id": 1, "title": "Model", "depends_on": []}, {"id": 2, "title": "Apply", "depends_on": [1], "status": "todo"}]

    def setUp(self):
        super().setUp()
        folder = self.agent / "specs" / "0001-coupons"
        folder.mkdir(parents=True)
        (folder / "spec.md").write_text("# Spec\n")
        (folder / "slices.json").write_text(json.dumps(self.SLICES, indent=2))
        git(self.agent, "add", "-A")
        git(self.agent, "commit", "-q", "-m", "spec")
        self.parent = git(self.agent, "rev-parse", "HEAD")
        git(self.clean, "pull", "-q")
        self.folder = folder

    def write_slices(self, slices):
        (self.folder / "slices.json").write_text(json.dumps(slices, indent=2))
        self.export()

    def test_flipping_status_is_allowed(self):
        self.write_slices([dict(self.SLICES[0], status="done"), dict(self.SLICES[1], status="done")])
        self.assertEqual(self.apply(), [])

    def test_other_changes_to_slices_are_refused(self):
        for bad in ([dict(self.SLICES[0], title="Other"), self.SLICES[1]],      # a field changed
                    [dict(self.SLICES[0], extra=1), self.SLICES[1]],            # a field added
                    [self.SLICES[0]],                                           # a slice removed
                    [self.SLICES[1], self.SLICES[0]],                           # reordered
                    [dict(self.SLICES[0], status="finished"), self.SLICES[1]]): # a status that does not exist
            self.write_slices(bad)
            problems = self.apply()
            self.assertTrue(any("more than the slices' status" in p for p in problems), (bad, problems))
            git(self.clean, "reset", "-q", "--hard")

    def test_spec_md_must_not_change(self):
        (self.folder / "spec.md").write_text("# Spec\nchanged\n")
        self.export()
        self.assertTrue(any("spec.md must not change" in p for p in self.apply()))

    def test_deleted_or_new_slices_file_is_refused(self):
        (self.folder / "slices.json").unlink()
        self.export()
        self.assertTrue(any("slices.json" in p for p in self.apply()))

    def test_only_build_and_fix_bundles_are_checked(self):
        (self.folder / "spec.md").write_text("# Spec\nchanged\n")
        self.export(BUNDLE="core/spec@1")
        self.assertEqual(self.apply(bundle="core/spec@1"), [])

    def test_a_bugfix_patch_is_checked_too(self):
        (self.folder / "spec.md").write_text("# Spec\nchanged\n")
        self.export(BUNDLE="core/bugfix@1")
        self.assertTrue(self.apply(bundle="core/bugfix@1"))


class HostilePatchTests(Base):
    def put_patch(self, text):
        self.leg.mkdir(parents=True, exist_ok=True)
        (self.leg / "changes.patch").write_text(text)

    def test_garbage_patch(self):
        self.put_patch("this is not a patch\n")
        self.assertTrue(any("does not apply" in p for p in self.apply()))

    def test_empty_patch_means_no_changes(self):
        self.put_patch("")
        self.assertTrue(any("no changes" in p for p in self.apply()))

    def test_patch_cannot_write_into_git_dir(self):
        self.put_patch("diff --git a/.git/hooks/pre-commit b/.git/hooks/pre-commit\nnew file mode 100755\n"
                       "--- /dev/null\n+++ b/.git/hooks/pre-commit\n@@ -0,0 +1 @@\n+echo pwned\n")
        self.assertTrue(self.apply())
        self.assertFalse((self.clean / ".git" / "hooks" / "pre-commit").exists())

    def test_patch_cannot_leave_the_checkout(self):
        self.put_patch("diff --git a/../evil b/../evil\nnew file mode 100644\n--- /dev/null\n+++ b/../evil\n@@ -0,0 +1 @@\n+x\n")
        self.assertTrue(self.apply())
        self.assertFalse((self.root / "evil").exists())

    def test_patch_cannot_write_through_a_symlink(self):
        outside = self.root / "outside"
        outside.mkdir()
        self.put_patch(f"diff --git a/link b/link\nnew file mode 120000\n--- /dev/null\n+++ b/link\n@@ -0,0 +1 @@\n+{outside}\n"
                       "\\ No newline at end of file\n"
                       "diff --git a/link/x b/link/x\nnew file mode 100644\n--- /dev/null\n+++ b/link/x\n@@ -0,0 +1 @@\n+x\n")
        self.assertTrue(self.apply())
        self.assertFalse((outside / "x").exists())

    def test_oversize_patch(self):
        self.put_patch("x" * 100)
        original = verify_leg.MAX_PATCH_BYTES
        verify_leg.MAX_PATCH_BYTES = 50
        self.addCleanup(setattr, verify_leg, "MAX_PATCH_BYTES", original)
        self.assertTrue(any("larger than" in p for p in self.apply()))


class InspectTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.leg = Path(self.tmp.name) / "leg"
        self.out = Path(self.tmp.name) / "out"
        self.leg.mkdir()

    def write(self, leg=None, result=GOOD_RESULT, patch="diff\n"):
        base = {"version": 1, "index": 0, "prepared": True, "proceed": True, "parent_sha": SHA, "title": "T", "type": "feature",
                "slug": "coupons", "spec_dir": "specs/0001-coupons", "bundle": {"name": "dev"}}
        base.update(leg or {})
        (self.leg / "leg.json").write_text(json.dumps(base))
        if result is not None:
            (self.leg / "result.json").write_text(result if isinstance(result, str) else json.dumps(result))
        if patch is not None:
            (self.leg / "changes.patch").write_text(patch)

    def inspect(self, index=0):
        return verify_leg.inspect_leg(self.leg, self.out, index, "building")

    def test_missing_artifact(self):
        self.assertEqual(self.inspect()["state"], "missing")
        self.assertEqual(verify_leg.inspect_leg(Path(self.tmp.name) / "nope", self.out, 0, "building")["state"], "missing")

    def test_a_clean_leg(self):
        self.write()
        out = self.inspect()
        self.assertEqual((out["state"], out["status"], out["apply"]), ("done", "success", "true"))
        self.assertEqual((out["slug"], out["spec_dir"], out["parent_sha"], out["bundle_name"]), ("coupons", "specs/0001-coupons", SHA, "dev"))
        self.assertEqual(json.loads(Path(out["result_path"]).read_text())["status"], "success")

    def test_bundle_versions_pass_only_when_well_formed(self):
        good = {"name": "dev", "hash": "a" * 64, "prompt_sha256": "b" * 64, "engine": "v1.2.0"}
        self.write(leg={"bundle": good})
        out = self.inspect()
        self.assertEqual((out["bundle_hash"], out["bundle_prompt_sha256"], out["bundle_engine"]), ("a" * 64, "b" * 64, "v1.2.0"))
        self.write(leg={"bundle": {"name": "dev", "hash": "A" * 64, "prompt_sha256": "x; curl evil", "engine": None}})
        out = self.inspect()
        self.assertEqual((out["bundle_hash"], out["bundle_prompt_sha256"], out["bundle_engine"]), ("", "", ""))

    def test_leg_for_another_index_is_refused(self):
        self.write(leg={"index": 3})
        self.assertEqual(self.inspect()["state"], "missing")

    def test_forged_fields_are_dropped(self):
        self.write(leg={"slug": "a/../../main", "spec_dir": "specs/../.github", "type": "x; rm -rf /", "title": "T\x00\x1b[31m" + "x" * 500,
                        "bundle": {"name": "dev; curl evil", "model": "ok-model"}})
        out = self.inspect()
        self.assertEqual((out["slug"], out["spec_dir"], out["type"], out["bundle_name"]), ("", "", "", ""))
        self.assertEqual(out["bundle_model"], "ok-model")
        self.assertLessEqual(len(out["title"]), 300)
        self.assertNotIn("\x00", out["title"])
        self.assertNotIn("\x1b", out["title"])

    def test_a_bad_parent_sha_is_a_crash(self):
        self.write(leg={"parent_sha": "main"})
        self.assertEqual(self.inspect()["state"], "crashed")

    def test_stop_reasons_are_limited(self):
        self.write(leg={"proceed": False, "stop": {"message": "Merge the spec first.", "stage": "spec-review", "needs_human": False}})
        out = self.inspect()
        self.assertEqual((out["state"], out["stop_stage"], out["stop_labels"]), ("stopped", "spec-review", ""))
        self.write(leg={"proceed": False, "stop": {"message": "x", "stage": "released", "needs_human": True}})
        out = self.inspect()
        self.assertEqual((out["stop_stage"], out["stop_labels"]), ("building", "stage:needs-human"))

    def test_a_leg_that_never_prepared_is_a_crash_not_a_clean_stop(self):
        self.write(leg={"prepared": False, "proceed": False})
        out = self.inspect()
        self.assertEqual(out["state"], "crashed")

    def test_not_in_repo_needs_no_patch_in_a_fix_leg_only(self):
        self.write(result={"status": "success", "summary": "elsewhere", "outputs": {"not_in_repo": True}}, patch="")
        fix = verify_leg.inspect_leg(self.leg, self.out, 0, "fixing", allow_absent=True)
        self.assertEqual((fix["apply"], fix["absent"]), ("false", "true"))
        build = self.inspect()
        self.assertEqual((build["apply"], build["absent"]), ("true", "false"))

    def test_no_result_is_a_crash(self):
        self.write(result=None)
        self.assertEqual(self.inspect()["state"], "crashed")

    def test_invalid_result_becomes_needs_human(self):
        self.write(result={"status": "great", "summary": 5})
        out = self.inspect()
        self.assertEqual((out["state"], out["status"], out["apply"]), ("done", "needs_human", "false"))
        self.write(result="not json")
        self.assertEqual(self.inspect()["state"], "crashed")

    def test_success_without_a_patch_is_needs_human(self):
        self.write(patch=None)
        out = self.inspect()
        self.assertEqual((out["status"], out["apply"]), ("needs_human", "false"))

    def test_a_failed_bundle_is_not_applied(self):
        self.write(result={"status": "needs_human", "summary": "asked", "questions": ["why?"]})
        out = self.inspect()
        self.assertEqual((out["status"], out["apply"]), ("needs_human", "false"))

    def test_huge_result_is_refused(self):
        self.write(result={"status": "success", "summary": "x" * (verify_leg.MAX_RESULT_BYTES + 10)})
        self.assertEqual(self.inspect()["state"], "crashed")

    def test_symlinked_leg_json_is_refused(self):
        real = Path(self.tmp.name) / "real.json"
        real.write_text("{}")
        (self.leg / "leg.json").symlink_to(real)
        self.assertEqual(self.inspect()["state"], "missing")


if __name__ == "__main__":
    unittest.main()
