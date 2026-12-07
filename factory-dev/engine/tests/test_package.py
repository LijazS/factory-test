import hashlib
import subprocess
import importlib
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

ENGINE = Path(__file__).resolve().parents[1]
ROOT = ENGINE.parents[1]
sys.path.insert(0, str(ROOT / "factory-dev" / "scripts"))

package = importlib.import_module("package")

INTAKE = """\
name: engine-intake
on:
  workflow_call:
jobs:
  intake:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Load config
        uses: ./factory-dev/engine/actions/load-config   # local action
        with:
          config-path: factory.yml

      # Runs a script from the engine.
      - name: Plan
        run: node factory-dev/engine/actions/sensors/sensors.js plan
  other:
    runs-on: ubuntu-latest
    steps:
      - uses: ./factory-dev/engine/actions/set-status
"""

CALLER = """\
jobs:
  intake:
    # "acme" is a placeholder.
    uses: acme/factory-engine/.github/workflows/intake.yml@v1
    secrets: inherit
"""


def digests(root):
    return {p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(Path(root).rglob("*")) if p.is_file()}


def put(root, rel, text, mode=None):
    path = Path(root) / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    if mode:
        path.chmod(mode)


def make_repo(root, extra_template=None):
    """A tiny dev repo with the same layout as the real one."""
    put(root, "factory-dev/engine/actions/load-config/action.yml", "name: load\n")
    put(root, "factory-dev/engine/actions/load-config/tests/t.py", "acme/x\n")
    put(root, "factory-dev/engine/actions/load-config/run.sh", "#!/bin/sh\necho hi\n", 0o755)
    put(root, "factory-dev/engine/bundles/spec/bundle.yml", "name: spec\n")
    put(root, "factory-dev/engine/bundles/spec/tests/good/input.json", '{"repo": "acme/shop"}\n')
    put(root, "factory-dev/engine/schemas/a.json", "{}\n")
    put(root, "factory-dev/engine/runtime/fake/run.sh", "echo\n")
    put(root, "factory-dev/engine/labels.json", "[]\n")
    put(root, "factory-dev/engine/README.md", "dev notes: factory-dev/engine\n")
    put(root, "factory-dev/dashboard/index.html", "<p>dashboard</p>\n")
    put(root, "factory-dev/dashboard/src/pentest.js", "const P = 'factory-dev/template/security/a.md';\n")
    put(root, "factory-dev/dashboard/tests/a.test.js", "factory-dev/dashboard\n")
    put(root, "factory-dev/github-app/manifest.json", '{"url": "https://github.com/acme/app"}\n')
    put(root, ".github/workflows/engine-intake.yml", INTAKE)
    put(root, ".github/workflows/ci-engine.yml", "name: ci\n")
    put(root, "factory-dev/template/factory.yml", "apps: []\n")
    put(root, "factory-dev/template/.github/workflows/factory-intake.yml", CALLER)
    for rel, text in (extra_template or {}).items():
        put(root, "factory-dev/template/" + rel, text)
    return Path(root)


class PackageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = make_repo(Path(self.tmp.name) / "repo")
        self.out = Path(self.tmp.name) / "out"

    def run_package(self, version="v2.3.4", org="lumen", out=None):
        return package.package(version, org, out or self.out, repo=self.repo, allow_dirty=True)

    def test_engine_tree_layout_and_renames(self):
        self.run_package()
        eng = self.out / "factory-engine"
        self.assertTrue((eng / ".github/workflows/intake.yml").is_file())
        self.assertFalse((eng / ".github/workflows/engine-intake.yml").exists())
        self.assertFalse((eng / ".github/workflows/ci-engine.yml").exists())
        self.assertEqual((eng / "VERSION").read_text(), "v2.3.4\n")
        for rel in ("actions/load-config/action.yml", "bundles/spec/bundle.yml", "schemas/a.json",
                    "runtime/fake/run.sh", "labels.json", "dashboard/index.html", "github-app/manifest.json"):
            self.assertTrue((eng / rel).is_file(), rel)

    def test_leaves_out_tests_and_dev_docs(self):
        self.run_package()
        eng = self.out / "factory-engine"
        self.assertFalse((eng / "actions/load-config/tests").exists())
        self.assertFalse((eng / "bundles/spec/tests").exists())
        self.assertFalse((eng / "dashboard/tests").exists())
        self.assertFalse((eng / "README.md").exists())

    def test_workflow_rewrites(self):
        self.run_package()
        text = (self.out / "factory-engine/.github/workflows/intake.yml").read_text()
        self.assertIn("uses: lumen/factory-engine/actions/load-config@v2   # local action", text)
        self.assertIn("uses: lumen/factory-engine/actions/set-status@v2\n", text)
        self.assertIn("node .factory-engine/actions/sensors/sensors.js plan", text)
        self.assertNotIn("./factory-dev", text)

    def test_other_text_rewrites(self):
        self.run_package()
        eng = self.out / "factory-engine"
        self.assertIn("'security/a.md'", (eng / "dashboard/src/pentest.js").read_text())
        self.assertIn("lumen/app", (eng / "github-app/manifest.json").read_text())

    def test_template_callers_rewritten(self):
        self.run_package()
        text = (self.out / "factory-template/.github/workflows/factory-intake.yml").read_text()
        self.assertIn("uses: lumen/factory-engine/.github/workflows/intake.yml@v2", text)
        self.assertNotIn("acme/", text)
        self.assertTrue((self.out / "factory-template/factory.yml").is_file())

    def test_engine_fetch_step_comes_before_the_first_script_step(self):
        self.run_package()
        wf = yaml.safe_load((self.out / "factory-engine/.github/workflows/intake.yml").read_text())
        steps = wf["jobs"]["intake"]["steps"]
        names = [s.get("name", "") for s in steps]
        fetch = names.index("Fetch the engine files")
        plan = names.index("Plan")
        self.assertLess(fetch, plan)
        self.assertEqual(steps[fetch]["with"], {"repository": "lumen/factory-engine", "ref": "v2",
                                                "path": ".factory-engine", "persist-credentials": False})
        self.assertEqual(sum(n == "Fetch the engine files" for n in names), 1)
        # A job that only uses remote actions gets no fetch step.
        other = [s.get("name", "") for s in wf["jobs"]["other"]["steps"]]
        self.assertNotIn("Fetch the engine files", other)

    def test_executable_bit_is_kept(self):
        self.run_package()
        eng = self.out / "factory-engine"
        self.assertTrue((eng / "actions/load-config/run.sh").stat().st_mode & 0o111)
        self.assertFalse((eng / "labels.json").stat().st_mode & 0o111)

    def test_deterministic(self):
        self.run_package(out=Path(self.tmp.name) / "one")
        self.run_package(out=Path(self.tmp.name) / "two")
        first, second = digests(Path(self.tmp.name) / "one"), digests(Path(self.tmp.name) / "two")
        self.assertEqual(first, second)
        self.assertGreater(len(first), 10)

    def test_self_check_fails_on_a_leftover_in_the_source(self):
        # A path form the rewrites do not know about: the self-check must stop the run.
        put(self.repo, "factory-dev/template/README.md", "see factory-dev/dogfood/factory.yml\n")
        with self.assertRaises(package.PackageError) as ctx:
            self.run_package()
        self.assertIn("self-check failed", str(ctx.exception))
        self.assertIn("factory-dev/dogfood", str(ctx.exception))

    def test_self_check_finds_planted_leftovers(self):
        out = Path(self.tmp.name) / "planted"
        put(out, "a/ok.txt", "nothing here\n")
        self.assertEqual(package.self_check(out), [])
        put(out, "b/x.yml", "uses: ./factory-dev/engine/actions/x\n")
        put(out, "c/y.md", "first line\nuses acme/factory-engine\n")
        problems = package.self_check(out)
        self.assertEqual(len(problems), 2)
        self.assertTrue(problems[0].startswith("b/x.yml:1"))
        self.assertTrue(problems[1].startswith("c/y.md:2"))

    def test_refuses_existing_output(self):
        self.run_package()
        with self.assertRaises(package.PackageError):
            self.run_package()

    def test_bad_arguments(self):
        for version in ("1.4", "latest", "v1.4.0-rc1"):
            with self.assertRaises(package.PackageError):
                self.run_package(version=version)
        with self.assertRaises(package.PackageError):
            self.run_package(org="bad/org")

    def test_version_without_v_is_accepted(self):
        self.run_package(version="1.0.0")
        self.assertEqual((self.out / "factory-engine/VERSION").read_text(), "v1.0.0\n")

    def test_dirty_tree_is_refused_unless_allowed(self):
        git = ["git", "-c", "user.name=t", "-c", "user.email=t@example.com"]
        subprocess.run(git + ["init", "-q"], cwd=self.repo, check=True)
        subprocess.run(["git", "add", "-A"], cwd=self.repo, check=True)
        subprocess.run(git + ["commit", "-q", "-m", "x"], cwd=self.repo, check=True)
        package.package("v1.0.0", "lumen", Path(self.tmp.name) / "clean", repo=self.repo)
        put(self.repo, "factory-dev/engine/schemas/b.json", "{}\n")
        with self.assertRaises(package.PackageError) as ctx:
            package.package("v1.0.0", "lumen", Path(self.tmp.name) / "dirty", repo=self.repo)
        self.assertIn("--allow-dirty", str(ctx.exception))
        package.package("v1.0.0", "lumen", Path(self.tmp.name) / "dirty", repo=self.repo, allow_dirty=True)


class RealRepoTest(unittest.TestCase):
    """The real dev tree packages cleanly: no leftover dev path or placeholder org, same output twice."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.root = Path(cls.tmp.name)
        for name in ("one", "two"):
            package.package("v1.2.3", "lumen", cls.root / name, allow_dirty=True)

    def test_clean_and_deterministic(self):
        self.assertEqual(package.self_check(self.root / "one"), [])
        self.assertEqual(digests(self.root / "one"), digests(self.root / "two"))
        self.assertTrue((self.root / "one/factory-engine/.github/workflows/intake.yml").is_file())
        self.assertTrue((self.root / "one/factory-template/factory.yml").is_file())

    def test_every_job_fetches_the_engine_before_reading_it(self):
        for wf_path in sorted((self.root / "one/factory-engine/.github/workflows").glob("*.yml")):
            wf = yaml.safe_load(wf_path.read_text())
            for job_name, job in (wf.get("jobs") or {}).items():
                fetched = False
                for step in job.get("steps") or []:
                    if step.get("name") == "Fetch the engine files":
                        fetched = True
                    body = yaml.dump({k: v for k, v in step.items() if k != "uses"})
                    if ".factory-engine" in body or "inputs.dashboard_path" in body:
                        self.assertTrue(fetched, f"{wf_path.name} job {job_name}: step {step.get('name')} reads the engine before it is fetched")


if __name__ == "__main__":
    unittest.main()
