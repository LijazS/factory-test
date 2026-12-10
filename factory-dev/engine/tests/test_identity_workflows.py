"""Identity layer (ADR-040, CONTRACTS.md section 37): every engine workflow gets its token from the identity action.

The built-in token is the default. The client's App is made only in client-app mode, and a token is never taken from an App
step directly. A new engine-*.yml that mints an App token by itself fails here.
"""
import pathlib
import re
import unittest

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[3]
ENGINE_WORKFLOWS = sorted((ROOT / ".github" / "workflows").glob("engine-*.yml"))
TEMPLATE_WORKFLOWS = sorted((ROOT / "factory-dev" / "template" / ".github" / "workflows").glob("*.yml"))
CALLERS = sorted((ROOT / ".github" / "workflows").glob("factory-*.yml")) + sorted((ROOT / "factory-dev" / "template" / ".github" / "workflows").glob("factory-*.yml"))
IDENTITY_JS = (ROOT / "factory-dev" / "engine" / "actions" / "identity" / "identity.js").read_text(encoding="utf-8")
KNOWN_NEEDS = set(re.findall(r"^  '([a-z-]+)': '", IDENTITY_JS, re.M))
APP_STEP = "actions/create-github-app-token@"
IDENTITY_LOCAL = "./factory-dev/engine/actions/identity"
# Jobs that run agent-written or other untrusted code: no App key, no client token.
UNTRUSTED_JOBS = {"agent", "pentest", "test"}
# These two jobs only read, and have no engine checkout (permissions {}), so they hand the checkout step the token directly.
FETCH_JOBS = {("engine-build.yml", "fetch"), ("engine-fix.yml", "fetch"), ("engine-migrate.yml", "fetch")}
HAS_APP_EXPR = "vars.FACTORY_IDENTITY == 'client-app'"


def load(path):
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def is_identity(step):
    uses = str(step.get("uses", ""))
    return uses == IDENTITY_LOCAL or uses.endswith("/actions/identity@v1")


def jobs_of(path):
    for name, job in (load(path).get("jobs") or {}).items():
        yield name, job, job.get("steps") or []


class IdentityActionTests(unittest.TestCase):
    def test_known_needs_were_read_from_the_script(self):
        self.assertEqual(KNOWN_NEEDS, {"cross-repo", "workflow-files", "ruleset-bypass", "dependabot-alerts", "variables-write", "pages-write"})

    def test_action_inputs_and_outputs(self):
        doc = load(ROOT / "factory-dev" / "engine" / "actions" / "identity" / "action.yml")
        self.assertEqual(set(doc["inputs"]), {"mode", "app-token", "app-slug", "client-token", "fallback-token", "needs"})
        self.assertEqual(set(doc["outputs"]), {"token", "bot-login"})
        self.assertEqual(doc["runs"]["using"], "composite")


class WorkflowIdentityTests(unittest.TestCase):
    def test_workflows_found(self):
        self.assertGreaterEqual(len(ENGINE_WORKFLOWS), 20)

    def test_every_has_app_expression_requires_client_app_mode(self):
        files = ENGINE_WORKFLOWS + TEMPLATE_WORKFLOWS + [ROOT / "factory-dev" / "scripts" / "package.py"]
        seen = 0
        for path in files:
            for line in path.read_text(encoding="utf-8").splitlines():
                if "HAS_APP:" in line and "${{" in line:
                    seen += 1
                    self.assertIn(HAS_APP_EXPR, line, f"{path.name}: {line.strip()}")
                    self.assertIn("secrets.FACTORY_APP_ID != ''", line, f"{path.name}: {line.strip()}")
        self.assertGreater(seen, 20)

    def test_no_job_makes_an_app_token_outside_client_app_mode(self):
        made = 0
        for path in ENGINE_WORKFLOWS + TEMPLATE_WORKFLOWS:
            for name, job, steps in jobs_of(path):
                app_steps = [s for s in steps if str(s.get("uses", "")).startswith(APP_STEP)]
                if not app_steps:
                    continue
                with self.subTest(workflow=path.name, job=name):
                    self.assertIn(HAS_APP_EXPR, str((job.get("env") or {}).get("HAS_APP", "")), "the job must define HAS_APP with the client-app mode")
                    for step in app_steps:
                        made += 1
                        self.assertIn("env.HAS_APP == 'true'", str(step.get("if", "")), f"step '{step.get('name')}' must run only in client-app mode")
        self.assertGreater(made, 30)

    def test_no_untrusted_job_sees_an_app_key_or_the_client_token(self):
        for path in ENGINE_WORKFLOWS:
            for name, job, steps in jobs_of(path):
                if name not in UNTRUSTED_JOBS:
                    continue
                with self.subTest(workflow=path.name, job=name):
                    text = yaml.safe_dump(job)
                    for forbidden in ("secrets.FACTORY_CLIENT_TOKEN", "secrets.FACTORY_APP_PRIVATE_KEY", APP_STEP):
                        self.assertNotIn(forbidden, text)

    def test_the_old_pick_the_token_steps_are_gone(self):
        for path in ENGINE_WORKFLOWS:
            text = path.read_text(encoding="utf-8")
            with self.subTest(workflow=path.name):
                self.assertNotIn("Pick the token", text)
                self.assertNotIn("FALLBACK_TOKEN", text)
                self.assertNotIn("APP_TOKEN:-", text)
                self.assertNotIn("TOKEN_IS_APP", text)

    def test_every_app_step_feeds_an_identity_step_and_nothing_reads_its_token_directly(self):
        for path in ENGINE_WORKFLOWS:
            for name, job, steps in jobs_of(path):
                app_ids = {s["id"] for s in steps if str(s.get("uses", "")).startswith(APP_STEP)}
                if not app_ids:
                    continue
                with self.subTest(workflow=path.name, job=name):
                    if (path.name, name) in FETCH_JOBS:
                        checkout = [s for s in steps if s.get("id") is None and str(s.get("uses", "")).startswith("actions/checkout@") and (s.get("with") or {}).get("token")]
                        self.assertEqual(len(checkout), 1)
                        token = checkout[0]["with"]["token"]
                        self.assertIn("steps.app-token.outputs.token || secrets.FACTORY_CLIENT_TOKEN", token)
                        continue
                    fed = set()
                    for step in steps:
                        text = yaml.safe_dump(step)
                        refs = {m.group(1) for m in re.finditer(r"steps\.([\w-]+)\.outputs\.(?:token|app-slug)", text)} & app_ids
                        if is_identity(step):
                            fed |= refs
                        else:
                            self.assertFalse(refs, f"step '{step.get('name') or step.get('uses')}' reads an App token directly; use the identity action's token")
                    self.assertEqual(fed, app_ids, "every App step must feed an identity step")

    def test_every_token_a_step_uses_comes_from_the_identity_action(self):
        for path in ENGINE_WORKFLOWS:
            for name, job, steps in jobs_of(path):
                identity_ids = {s["id"] for s in steps if is_identity(s) and s.get("id")}
                for step in steps:
                    if is_identity(step) or str(step.get("uses", "")).startswith(APP_STEP) or (path.name, name) in FETCH_JOBS:
                        continue
                    text = yaml.safe_dump(step)
                    for m in re.finditer(r"steps\.([\w-]+)\.outputs\.token", text):
                        with self.subTest(workflow=path.name, job=name, step=step.get("name") or step.get("uses")):
                            self.assertIn(m.group(1), identity_ids, "a token must come from an identity step")
                    with self.subTest(workflow=path.name, job=name, step=step.get("name") or step.get("uses"), what="no github.token fallback"):
                        self.assertNotRegex(text, r"outputs\.token \|\| github\.token")

    def test_identity_steps_are_wired_the_same_way_everywhere(self):
        count = 0
        for path in ENGINE_WORKFLOWS:
            for name, job, steps in jobs_of(path):
                checked_out = False
                for step in steps:
                    if str(step.get("uses", "")).startswith("actions/checkout@"):
                        checked_out = True
                    if not is_identity(step):
                        continue
                    count += 1
                    with self.subTest(workflow=path.name, job=name, step=step.get("name")):
                        self.assertTrue(checked_out, "the local identity action needs the checkout first")
                        w = step["with"]
                        self.assertEqual(w["mode"], "${{ vars.FACTORY_IDENTITY }}")
                        self.assertEqual(w["client-token"], "${{ secrets.FACTORY_CLIENT_TOKEN }}")
                        self.assertEqual(w["fallback-token"], "${{ github.token }}")
                        needs = str(w.get("needs", ""))
                        if needs and "${{" not in needs:
                            self.assertLessEqual({n.strip() for n in needs.split(",")}, KNOWN_NEEDS)
                        # An expression such as ${{ cond && 'cross-repo' || '' }}: every hyphenated literal in it is a need.
                        for literal in re.findall(r"'([a-z]+-[a-z-]+(?:,[a-z-]+)*)'", needs):
                            self.assertLessEqual(set(literal.split(",")), KNOWN_NEEDS)
        self.assertGreater(count, 30)

    def test_cross_repo_jobs_say_so(self):
        # Jobs that write or read a repo other than the factory repo name the need, so github-token mode fails early and clearly.
        expected = {
            ("engine-build.yml", "publish"), ("engine-build.yml", "link"), ("engine-fix.yml", "publish"), ("engine-fix.yml", "link"),
            ("engine-migrate.yml", "announce"), ("engine-migrate.yml", "publish"),
            ("engine-onboard.yml", "onboard"), ("engine-ops.yml", "run"), ("engine-qa.yml", "publish"),
            ("engine-release.yml", "release"), ("engine-review.yml", "fetch"), ("engine-review.yml", "publish"),
            ("engine-scan.yml", "scan"), ("engine-verify.yml", "prepare"), ("engine-verify.yml", "report"),
        }
        found = set()
        for path in ENGINE_WORKFLOWS:
            for name, job, steps in jobs_of(path):
                if any(is_identity(s) and "cross-repo" in str((s.get("with") or {}).get("needs", "")) for s in steps):
                    found.add((path.name, name))
        self.assertEqual(found, expected)

    def test_jobs_that_write_workflow_files_ask_for_them(self):
        # engine-migrate writes .github/workflows/*: the built-in token cannot, so github-token mode must stop with the identity message.
        found = set()
        for path in ENGINE_WORKFLOWS:
            for name, job, steps in jobs_of(path):
                if any(is_identity(s) and "workflow-files" in str((s.get("with") or {}).get("needs", "")) for s in steps):
                    found.add((path.name, name))
        self.assertEqual(found, {("engine-migrate.yml", "announce"), ("engine-migrate.yml", "publish")})

    def test_the_engine_sync_job_needs_workflow_files(self):
        job = load(TEMPLATE_WORKFLOWS[0].parent / "sync-engine.yml")["jobs"]["sync"]
        needs = [s["with"]["needs"] for s in job["steps"] if is_identity(s)]
        self.assertEqual(needs, ["cross-repo,workflow-files"])


class SecretPlumbingTests(unittest.TestCase):
    def test_every_engine_workflow_that_takes_the_app_secrets_takes_the_client_token_too(self):
        for path in ENGINE_WORKFLOWS:
            secrets = ((load(path).get(True) or {}).get("workflow_call") or {}).get("secrets") or {}
            if "FACTORY_APP_ID" not in secrets:
                continue
            with self.subTest(workflow=path.name):
                self.assertIn("FACTORY_CLIENT_TOKEN", secrets)
                self.assertFalse(secrets["FACTORY_CLIENT_TOKEN"].get("required"))

    def test_every_caller_passes_the_client_token_where_it_passes_the_app_secrets(self):
        self.assertGreaterEqual(len(CALLERS), 38)
        for path in CALLERS:
            for name, job in (load(path).get("jobs") or {}).items():
                passed = job.get("secrets")
                if not isinstance(passed, dict) or "FACTORY_APP_ID" not in passed:
                    continue
                with self.subTest(workflow=str(path.relative_to(ROOT)), job=name):
                    self.assertEqual(passed.get("FACTORY_CLIENT_TOKEN"), "${{ secrets.FACTORY_CLIENT_TOKEN }}")


if __name__ == "__main__":
    unittest.main()
