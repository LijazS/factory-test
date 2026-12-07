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

AGENT = """\
name: engine-agent
on:
  workflow_call:
jobs:
  plan:
    if: vars.FACTORY_STOP == ''
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Plan
        run: node factory-dev/engine/actions/sensors/sensors.js plan
  agent:
    needs: plan
    runs-on: ubuntu-latest
    environment: pentest   # secrets live here
    steps:
      - uses: actions/checkout@v4
      - name: Stage the engine
        run: cp -R factory-dev/engine/. "$RUNNER_TEMP/engine/"
  other:
    needs: [plan, agent]
    runs-on: ubuntu-latest
    steps:
      - name: Publish
        run: node factory-dev/engine/actions/publish/publish.js
  test:
    needs:
      - plan
    runs-on: ubuntu-latest
    steps:
      - run: bash factory-dev/engine/bundles/verify/run.sh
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
    put(root, ".github/workflows/engine-agent.yml", AGENT)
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
                                                "path": ".factory-engine", "persist-credentials": False,
                                                "token": "${{ steps.engine-token.outputs.token || github.token }}"})
        self.assertEqual(sum(n == "Fetch the engine files" for n in names), 1)
        # A job that only uses remote actions gets no fetch step.
        other = [s.get("name", "") for s in wf["jobs"]["other"]["steps"]]
        self.assertNotIn("Fetch the engine files", other)

    def test_engine_token_step_precedes_the_fetch_and_is_read_only(self):
        """ADR-039: a contents: read App token for the engine repo only, minted when the App exists, key only in `with:`."""
        self.run_package()
        wf = yaml.safe_load((self.out / "factory-engine/.github/workflows/intake.yml").read_text())
        steps = wf["jobs"]["intake"]["steps"]
        names = [s.get("name", "") for s in steps]
        check, mint, fetch = (names.index(n) for n in ("Check for the App", "Create the engine read token", "Fetch the engine files"))
        self.assertLess(check, mint)
        self.assertLess(mint, fetch)
        self.assertEqual(steps[mint]["id"], "engine-token")
        self.assertTrue(steps[mint]["uses"].startswith("actions/create-github-app-token@"))
        self.assertEqual(steps[mint]["if"], "steps.engine-app.outputs.has_app == 'true'")
        self.assertEqual(steps[mint]["with"], {
            "app-id": "${{ secrets.FACTORY_APP_ID }}", "private-key": "${{ secrets.FACTORY_APP_PRIVATE_KEY }}",
            "owner": "lumen", "repositories": "factory-engine", "permission-contents": "read"})
        # Read-only and nothing else requested.
        permissions = [k for k in steps[mint]["with"] if k.startswith("permission-")]
        self.assertEqual(permissions, ["permission-contents"])
        # The key is never in env, on any step, and the check step only reads whether the App id exists.
        for step in steps:
            self.assertNotIn("FACTORY_APP_PRIVATE_KEY", str(step.get("env", "")), step.get("name"))
        self.assertEqual(steps[check]["env"], {"HAS_APP": "${{ secrets.FACTORY_APP_ID != '' }}"})
        self.assertNotIn("PRIVATE_KEY", str(steps[check]))
        # The fetch uses the minted token and falls back to the default token (enough for a public engine).
        self.assertEqual(steps[fetch]["with"]["token"], "${{ steps.engine-token.outputs.token || github.token }}")
        # A job with no engine reads gets none of these steps.
        other = [s.get("name", "") for s in wf["jobs"]["other"]["steps"]]
        self.assertNotIn("Create the engine read token", other)

    def test_untrusted_jobs_never_hold_the_app_key_and_unpack_the_engine_from_an_artifact(self):
        """ADR-039 and finding N1: agent, pentest and test jobs get no token step; engine-fetch hands them the engine."""
        self.run_package()
        text = (self.out / "factory-engine/.github/workflows/agent.yml").read_text()
        jobs = yaml.safe_load(text)["jobs"]
        for name in ("agent", "test"):
            body = yaml.dump(jobs[name])
            for forbidden in ("create-github-app-token", "secrets.FACTORY_APP_PRIVATE_KEY", "FACTORY_APP_ID", "engine-token"):
                self.assertNotIn(forbidden, body, f"{name} must not contain {forbidden}")
            self.assertIn("engine-fetch", jobs[name]["needs"], name)
            names = [st.get("name", "") for st in jobs[name]["steps"]]
            self.assertLess(names.index("Download the engine files"), names.index("Unpack the engine files"))
            self.assertNotIn("Fetch the engine files", names)
        # needs keeps its old entries, in all three forms (scalar, list, block list).
        self.assertEqual(jobs["agent"]["needs"], ["plan", "engine-fetch"])
        self.assertEqual(jobs["test"]["needs"], ["plan", "engine-fetch"])
        # The download is before the first step that reads the engine.
        agent_steps = jobs["agent"]["steps"]
        agent_names = [st.get("name", "") for st in agent_steps]
        self.assertLess(agent_names.index("Unpack the engine files"), agent_names.index("Stage the engine"))
        self.assertEqual(next(st for st in agent_steps if st.get("name") == "Download the engine files")["with"]["name"],
                         "factory-engine-${{ github.run_attempt }}")
        # A trusted job keeps the direct token and checkout.
        trusted = [st.get("name", "") for st in jobs["other"]["steps"]]
        self.assertIn("Create the engine read token", trusted)
        self.assertNotIn("engine-fetch", str(jobs["other"].get("needs")))
        self.assertNotIn("engine-fetch", str(jobs["plan"].get("needs")))

    def test_engine_fetch_job_is_read_only_and_skipped_when_stopped(self):
        self.run_package()
        jobs = yaml.safe_load((self.out / "factory-engine/.github/workflows/agent.yml").read_text())["jobs"]
        fetch = jobs["engine-fetch"]
        self.assertEqual(fetch["permissions"], {})
        self.assertEqual(fetch["if"], "vars.FACTORY_STOP == ''")
        self.assertNotIn("needs", fetch)
        self.assertEqual(fetch["environment"], "pentest", "secrets kept in the untrusted jobs' environment must reach the fetch job")
        steps = fetch["steps"]
        names = [st.get("name", "") for st in steps]
        self.assertLess(names.index("Create the engine read token"), names.index("Fetch the engine files"))
        self.assertLess(names.index("Fetch the engine files"), names.index("Upload the engine files"))
        mint = steps[names.index("Create the engine read token")]
        self.assertEqual([k for k in mint["with"] if k.startswith("permission-")], ["permission-contents"])
        self.assertEqual(mint["with"]["permission-contents"], "read")
        self.assertEqual(mint["with"]["repositories"], "factory-engine")
        for st in steps:
            self.assertNotIn("PRIVATE_KEY", str(st.get("env", "")))
        upload = steps[names.index("Upload the engine files")]
        self.assertEqual(upload["with"]["name"], "factory-engine-${{ github.run_attempt }}")
        # No untrusted job in this workflow means no fetch job in a workflow that has none.
        intake = yaml.safe_load((self.out / "factory-engine/.github/workflows/intake.yml").read_text())["jobs"]
        self.assertNotIn("engine-fetch", intake)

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

    def workflows(self):
        for wf_path in sorted((self.root / "one/factory-engine/.github/workflows").glob("*.yml")):
            yield wf_path, yaml.safe_load(wf_path.read_text())

    def test_every_job_fetches_the_engine_before_reading_it(self):
        for wf_path, wf in self.workflows():
            for job_name, job in (wf.get("jobs") or {}).items():
                got = False
                minted = False
                downloaded = False
                for step in job.get("steps") or []:
                    if step.get("name") == "Create the engine read token":
                        minted = True
                    if step.get("name") == "Download the engine files":
                        downloaded = True
                    if step.get("name") == "Fetch the engine files":
                        self.assertTrue(minted, f"{wf_path.name} job {job_name}: the engine is fetched before its read token is minted")
                        got = True
                    if step.get("name") == "Unpack the engine files":
                        self.assertTrue(downloaded, f"{wf_path.name} job {job_name}: unpacked before the download")
                        got = True
                    body = yaml.dump({k: v for k, v in step.items() if k != "uses"})
                    if step.get("name") in ("Create the engine read token", "Check for the App"):
                        self.assertNotIn("permission-contents: write", body)
                        self.assertNotIn("PRIVATE_KEY", yaml.dump(step.get("env", {})))
                    if ".factory-engine" in body or "inputs.dashboard_path" in body:
                        self.assertTrue(got, f"{wf_path.name} job {job_name}: step {step.get('name')} reads the engine before it is fetched")

    def test_untrusted_jobs_have_no_app_key_and_take_the_engine_from_engine_fetch(self):
        seen = set()
        for wf_path, wf in self.workflows():
            jobs = wf.get("jobs") or {}
            for job_name, job in jobs.items():
                if job_name not in package.UNTRUSTED_JOBS:
                    continue
                body = yaml.dump(job)
                # Nothing package.py adds puts a token step in an untrusted job.
                self.assertNotIn("Create the engine read token", body, f"{wf_path.name} job {job_name}")
                self.assertNotIn("engine-token", body, f"{wf_path.name} job {job_name}")
                # Known exception, already in the dev workflow (ISSUES #49): the review agent holds a read-only App token step.
                if (wf_path.name, job_name) != ("review.yml", "agent"):
                    self.assertNotIn("create-github-app-token", body, f"{wf_path.name} job {job_name}")
                    self.assertNotIn("secrets.FACTORY_APP_PRIVATE_KEY", body, f"{wf_path.name} job {job_name}")
                names = [st.get("name", "") for st in job.get("steps") or []]
                if "Unpack the engine files" in names:
                    seen.add(wf_path.name)
                    self.assertIn("engine-fetch", job["needs"] if isinstance(job["needs"], list) else [job["needs"]], f"{wf_path.name} {job_name}")
                    fetch = jobs["engine-fetch"]
                    self.assertEqual(fetch["permissions"], {}, wf_path.name)
                    self.assertEqual(fetch["if"], "vars.FACTORY_STOP == ''", wf_path.name)
                    mint = next(st for st in fetch["steps"] if st.get("name") == "Create the engine read token")
                    self.assertEqual(mint["with"]["permission-contents"], "read")
                    self.assertEqual([k for k in mint["with"] if k.startswith("permission-")], ["permission-contents"])
                self.assertNotIn("Fetch the engine files", names, f"{wf_path.name} job {job_name} must not check the engine out itself")
        self.assertTrue({"spec.yml", "build.yml", "fix.yml", "pentest.yml", "review.yml", "qa.yml", "investigate.yml"} <= seen, seen)

    def test_workflows_without_untrusted_jobs_have_no_engine_fetch_job(self):
        for wf_path, wf in self.workflows():
            jobs = wf.get("jobs") or {}
            if "engine-fetch" in jobs:
                self.assertTrue(any(n in package.UNTRUSTED_JOBS for n in jobs), wf_path.name)


if __name__ == "__main__":
    unittest.main()
