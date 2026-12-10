"""engine-migrate.yml (CI mode of migrate-ci, CONTRACTS.md section 39) and the attestation rules of every engine workflow.

The migrate workflow must keep the build layout (agent without a write token -> publish on a fresh runner), ask the identity action for
workflow-file changes, honour the stop line, and sign its receipt in the publish job only. Attestation permissions
(id-token, attestations) belong to the jobs that attest and to nobody else.
"""
import pathlib
import re
import unittest

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[3]
WORKFLOWS_DIR = ROOT / ".github" / "workflows"
ENGINE_WORKFLOWS = sorted(WORKFLOWS_DIR.glob("engine-*.yml"))
MIGRATE = WORKFLOWS_DIR / "engine-migrate.yml"
ATTEST = "actions/attest-build-provenance@"
# engine-pages deploys with the Pages OIDC token, not an attestation; another lane owns that file.
ID_TOKEN_OTHER_USES = {("engine-pages.yml",)}


def load(path):
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def text_of(obj):
    return yaml.dump(obj, sort_keys=False)


def step_index(job, needle):
    for i, step in enumerate(job["steps"]):
        if needle in " ".join(str(step.get(k, "")) for k in ("name", "uses", "run")) or needle in str((step.get("with") or {}).get("script", "")):
            return i
    raise AssertionError(f"no step with '{needle}'")


def is_identity(step):
    return str(step.get("uses", "")) == "./factory-dev/engine/actions/identity"


class MigrateLayoutTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.doc = load(MIGRATE)
        cls.jobs = cls.doc["jobs"]

    def test_job_layout_and_inputs(self):
        self.assertEqual(list(self.jobs), ["stopped", "resolve", "announce", "fetch", "agent", "publish"])
        self.assertEqual(self.jobs["announce"]["needs"], "resolve")
        self.assertEqual(self.jobs["fetch"]["needs"], ["resolve", "announce"])
        self.assertEqual(self.jobs["agent"]["needs"], ["resolve", "announce", "fetch"])
        self.assertEqual(self.jobs["publish"]["needs"], ["resolve", "announce", "agent"])
        inputs = self.doc[True]["workflow_call"]["inputs"]
        self.assertEqual(set(inputs), {"issue_number", "target_repo", "templates", "manual_baseline_minutes", "requested_by", "config_path"})
        self.assertTrue(inputs["issue_number"]["required"])

    def test_stop_line(self):
        self.assertEqual(self.jobs["stopped"]["if"], "vars.FACTORY_STOP != ''")
        self.assertEqual(self.jobs["resolve"]["if"], "vars.FACTORY_STOP == ''")
        for name in ("announce", "fetch", "agent", "publish"):
            self.assertNotIn("always()", str(self.jobs[name].get("if", "")), name)
        # nothing runs unless the guarded job passed: every later job needs announce (and so resolve)
        for name in ("agent", "publish"):
            self.assertIn("needs.announce.result == 'success'", self.jobs[name]["if"])

    def test_announce_asks_for_workflow_files_before_any_model_runs(self):
        announce = self.jobs["announce"]
        identity = [s for s in announce["steps"] if is_identity(s)]
        self.assertEqual(len(identity), 1)
        needs = identity[0]["with"]["needs"]
        self.assertIn("'workflow-files,cross-repo'", needs)
        self.assertIn("|| 'workflow-files'", needs)
        # the agent job comes later and needs announce, so github-token mode ends the run before the model
        self.assertIn("announce", self.jobs["agent"]["needs"])
        hint = announce["steps"][step_index(announce, "Point to local mode")]
        self.assertIn("steps.token.outcome == 'failure'", hint["if"])
        self.assertIn("runtime/local.py migrate-ci --repo .", hint["run"])

    def test_publish_asks_for_workflow_files_and_cross_repo(self):
        publish = self.jobs["publish"]
        identity = [s for s in publish["steps"] if is_identity(s)]
        self.assertEqual(len(identity), 1)
        needs = identity[0]["with"]["needs"]
        self.assertIn("steps.scope.outputs.current == 'false' && 'workflow-files,cross-repo' || 'workflow-files'", needs)
        app = publish["steps"][step_index(publish, "Create the App token")]
        self.assertEqual(app["with"]["permission-workflows"], "write")
        self.assertIn("env.HAS_APP == 'true'", app["if"])

    def test_agent_job_holds_no_token_and_cannot_write(self):
        agent = self.jobs["agent"]
        self.assertEqual(agent["permissions"], {"contents": "read"})
        body = text_of(agent)
        for forbidden in ("secrets.FACTORY_APP_PRIVATE_KEY", "secrets.FACTORY_APP_ID", "secrets.FACTORY_CLIENT_TOKEN", "secrets.JIRA", "JIRA_BASE_URL",
                          "create-github-app-token", "permission-", "steps.token", "app-token", "id-token", "attestations", "attest-build-provenance",
                          "publish.js", "set_status.js", "record_activity.js", "github.token", "github-token"):
            self.assertNotIn(forbidden, body, f"the agent job must not reference {forbidden}")
        self.assertEqual(set(re.findall(r"secrets\.([A-Z_]+)", body)), {"ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"})

    def test_agent_converts_before_the_bundle_and_packs_after_it_even_when_it_crashed(self):
        agent = self.jobs["agent"]
        stage, convert, run, pack = (step_index(agent, n) for n in ("Stage the trusted engine", "ci_migrate.py\" prepare", "runner.py", "export_leg.py"))
        self.assertLess(stage, convert)
        self.assertLess(convert, run)
        self.assertLess(run, pack)
        self.assertIn("always()", agent["steps"][pack]["if"])
        self.assertLess(step_index(agent, "Install runner dependencies"), convert)
        # the converter and the runner come from the staged engine copy, never the workspace
        self.assertNotIn("factory-dev/engine", agent["steps"][convert]["run"])
        uploads = [s for s in agent["steps"] if "upload-artifact" in str(s.get("uses", ""))]
        self.assertEqual(uploads[0]["with"]["name"], "factory-agent-${{ github.run_attempt }}-0")
        self.assertTrue(uploads[0]["with"]["path"].endswith("/leg-out"))
        self.assertNotIn("factory-pr-", text_of(agent))

    def test_fetch_job_only_reads(self):
        fetch = self.jobs["fetch"]
        self.assertEqual(fetch["permissions"], {})
        body = text_of(fetch)
        self.assertIn("permission-contents: read", body)
        for forbidden in ("permission-contents: write", "runner.py", "JIRA_", "ANTHROPIC_API_KEY"):
            self.assertNotIn(forbidden, body)

    def test_publish_never_runs_agent_code_and_takes_its_engine_from_the_default_branch(self):
        publish = self.jobs["publish"]
        body = text_of(publish)
        for forbidden in ("runner.py", "claude-code", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "npm install", "factory-run", "repo_commands", "setup-node", "factory-target"):
            self.assertNotIn(forbidden, body)
        checkout = step_index(publish, "actions/checkout")
        self.assertEqual(publish["steps"][checkout]["with"]["ref"], "${{ needs.resolve.outputs.base }}")
        stage, download = step_index(publish, "Stage the trusted engine"), step_index(publish, "download-artifact")
        self.assertLess(checkout, stage)
        self.assertLess(stage, download)
        self.assertNotIn("agent-leg", publish["steps"][stage]["run"])
        self.assertLess(step_index(publish, "check-permission"), step_index(publish, "create-github-app-token"))

    def test_publish_validates_rebuilds_applies_verifies_then_publishes_then_attests(self):
        publish = self.jobs["publish"]
        order = [step_index(publish, n) for n in ("download-artifact", "verify_leg.py\" inspect", "Check out a clean copy", "ci_migrate.py\" rebuild",
                                                   "verify_leg.py\" apply", "ci_migrate.py\" verify", "publish.js", "Write the receipt",
                                                   "Record the receipt", ATTEST, "Show the controls", "migrate_status.js", "set-status")]
        self.assertEqual(order, sorted(order))
        self.assertEqual(len(set(order)), len(order))
        by_name = {s.get("name"): s for s in publish["steps"]}
        # the pull request is opened only from a verified result
        self.assertEqual(by_name["Open or update the pull request"]["if"], "steps.verify.outputs.status == 'success'")
        # the patch is applied on the converter commit this job made, not on the commit the artifact names
        apply_env = by_name["Apply the patch and check the limits"]["env"]
        self.assertEqual(apply_env["PARENT_SHA"], "${{ steps.rebuild.outputs.parent_sha }}")
        self.assertIn("steps.config.outputs.config_json", apply_env["BUNDLE"])
        self.assertEqual(apply_env["OVERRIDES_PATH"], "${{ runner.temp }}/overrides")
        self.assertEqual(apply_env["ENGINE_PATH"], "${{ runner.temp }}/engine")
        verify_env = by_name["Verify the migration"]["env"]
        self.assertEqual(verify_env["BASE_SHA"], "${{ steps.rebuild.outputs.base_sha }}")
        self.assertEqual(by_name["Open or update the pull request"]["env"]["PARENT_SHA"], "${{ steps.rebuild.outputs.base_sha }}")
        clean = by_name["Check out a clean copy of the target repo"]["with"]
        self.assertEqual(clean["fetch-depth"], 0)
        self.assertIs(clean["persist-credentials"], False)

    def test_receipt_is_attested_from_the_file_that_was_recorded(self):
        publish = self.jobs["publish"]
        record = publish["steps"][step_index(publish, "Record the receipt")]
        attest = publish["steps"][step_index(publish, ATTEST)]
        controls = publish["steps"][step_index(publish, "Show the controls")]
        self.assertEqual(record["env"]["RECEIPT_FILE"].split("   #")[0], "${{ runner.temp }}/receipt/receipt.json")
        self.assertEqual(attest["with"]["subject-path"], "${{ runner.temp }}/receipt/receipt.json")
        self.assertEqual(attest["if"], "steps.record.outcome == 'success'")
        self.assertTrue(attest["continue-on-error"])
        self.assertEqual(controls["env"]["RECEIPT_FILE"], "${{ runner.temp }}/receipt/receipt.json")
        self.assertLess(step_index(publish, "Make room for the receipt file"), step_index(publish, "Record the receipt"))

    def test_every_step_reference_points_at_an_earlier_step_and_every_needs_reference_at_a_needed_job(self):
        for job_name, job in self.jobs.items():
            seen = set()
            needs = job.get("needs", [])
            needs = [needs] if isinstance(needs, str) else needs
            for step in job.get("steps", []):
                body = text_of({k: v for k, v in step.items() if k != "id"})
                for ref in set(re.findall(r"steps\.([A-Za-z0-9_-]+)\.", body)):
                    self.assertIn(ref, seen, f"{job_name}: step '{step.get('name')}' uses steps.{ref} before it exists")
                if "id" in step:
                    seen.add(step["id"])
            body = text_of({k: v for k, v in job.items() if k != "steps"}) + text_of(job.get("steps", []))
            for ref in set(re.findall(r"needs\.([A-Za-z0-9_-]+)\.", body)):
                self.assertIn(ref, needs, f"{job_name}: uses needs.{ref} without needing it")

    def test_inputs_reach_scripts_only_through_env(self):
        # no ${{ inputs.* }} inside a run: or script: body (script injection)
        for name, job in self.jobs.items():
            for step in job.get("steps", []):
                for body in (str(step.get("run", "")), str((step.get("with") or {}).get("script", ""))):
                    self.assertNotIn("${{", body, f"{name}: step '{step.get('name')}' has an expression in its script")

    def test_callers_pass_what_the_workflow_asks_for(self):
        for path in (WORKFLOWS_DIR / "factory-migrate.yml", ROOT / "factory-dev" / "template" / ".github" / "workflows" / "factory-migrate.yml"):
            job = load(path)["jobs"]["migrate"]
            with self.subTest(caller=str(path.relative_to(ROOT))):
                self.assertEqual(job["permissions"], {"contents": "write", "pull-requests": "write", "issues": "write", "id-token": "write", "attestations": "write"})
                self.assertEqual(set(job["with"]) - {"config_path"}, {"issue_number", "target_repo", "templates", "manual_baseline_minutes"})
                self.assertEqual(job["secrets"]["FACTORY_CLIENT_TOKEN"], "${{ secrets.FACTORY_CLIENT_TOKEN }}")
                self.assertEqual(set(load(path)[True]), {"workflow_dispatch"})


class AttestationPermissionTests(unittest.TestCase):
    """id-token and attestations: write only on a job that attests, never on an agent job; attesting jobs hold both."""

    def attesting(self, job):
        return any(str(s.get("uses", "")).startswith(ATTEST) for s in job.get("steps", []))

    def test_permissions_match_attesting_jobs(self):
        attesting = set()
        for path in ENGINE_WORKFLOWS:
            for name, job in (load(path).get("jobs") or {}).items():
                perms = job.get("permissions") or {}
                with self.subTest(workflow=path.name, job=name):
                    self.assertNotEqual(perms.get("attestations"), "write") if not self.attesting(job) else None
                    if self.attesting(job):
                        attesting.add((path.name, name))
                        self.assertEqual(perms.get("id-token"), "write")
                        self.assertEqual(perms.get("attestations"), "write")
                    elif perms.get("id-token") == "write":
                        self.assertIn((path.name,), ID_TOKEN_OTHER_USES, "id-token: write is for attesting jobs only")
                    if name in ("agent", "pentest", "test"):
                        self.assertNotIn("id-token", perms)
                        self.assertNotIn("attestations", perms)
        self.assertEqual(attesting, {("engine-build.yml", "publish"), ("engine-fix.yml", "publish"), ("engine-migrate.yml", "publish"), ("engine-evidence.yml", "evidence")})

    def test_attesting_jobs_never_run_agent_code(self):
        for path in ENGINE_WORKFLOWS:
            for name, job in (load(path).get("jobs") or {}).items():
                if not self.attesting(job):
                    continue
                with self.subTest(workflow=path.name, job=name):
                    body = text_of(job)
                    for forbidden in ("runner.py", "claude-code", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "npm install"):
                        self.assertNotIn(forbidden, body)

    def test_the_attest_action_is_pinned_to_the_sha_the_release_workflow_uses(self):
        release = (WORKFLOWS_DIR / "release-engine.yml").read_text(encoding="utf-8")
        pins = set(re.findall(r"uses:\s*(actions/attest-build-provenance@[0-9a-f]{40})", release))
        self.assertEqual(len(pins), 1)
        for path in ENGINE_WORKFLOWS:
            for name, job in (load(path).get("jobs") or {}).items():
                for step in job.get("steps", []):
                    if str(step.get("uses", "")).startswith(ATTEST):
                        with self.subTest(workflow=path.name, job=name):
                            self.assertIn(str(step["uses"]).split(" #")[0], pins)

    def test_the_callers_grant_what_the_attesting_jobs_ask_for(self):
        dirs = [WORKFLOWS_DIR, ROOT / "factory-dev" / "template" / ".github" / "workflows"]
        for d in dirs:
            for caller in ("factory-build.yml", "factory-fix.yml", "factory-evidence.yml", "factory-migrate.yml"):
                with self.subTest(caller=f"{d.name}/{caller}"):
                    jobs = [j for j in load(d / caller)["jobs"].values() if "uses" in j]
                    self.assertEqual(len(jobs), 1)
                    self.assertEqual(jobs[0]["permissions"].get("id-token"), "write")
                    self.assertEqual(jobs[0]["permissions"].get("attestations"), "write")


class BuildAndFixReceiptTests(unittest.TestCase):
    def test_receipt_carries_versions_and_only_build_knows_the_spec_approval(self):
        for name in ("build", "fix"):
            text = (WORKFLOWS_DIR / f"engine-{name}.yml").read_text(encoding="utf-8")
            with self.subTest(workflow=name):
                for needle in ("RAN_HASH:", "RAN_PROMPT_SHA256:", "RAN_ENGINE:", "versions: {", "RECEIPT_FILE:", "Attest the receipt", "Show the controls on the pull request"):
                    self.assertIn(needle, text)
                self.assertEqual("spec_approval" in text, name == "build")
        build = load(WORKFLOWS_DIR / "engine-build.yml")["jobs"]["publish"]
        self.assertLess(step_index(build, "Find who approved the spec"), step_index(build, "Write the leg result"))
        spec = build["steps"][step_index(build, "Find who approved the spec")]
        self.assertTrue(spec["continue-on-error"])
        self.assertEqual(spec["with"]["github-token"], "${{ steps.token.outputs.token }}")


if __name__ == "__main__":
    unittest.main()
