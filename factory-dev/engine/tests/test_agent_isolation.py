"""Finding N1: the agent runs in its own job; the job that holds tokens never runs agent code (CONTRACTS.md section 11).

Reads engine-build.yml and engine-fix.yml and checks the layout: agent (no secrets, no writes) -> publish (fresh runner,
tokens, validates the artifact) -> link (reads only what publish leaves).
"""
import pathlib
import re
import unittest

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[3]
WORKFLOWS = {name: ROOT / ".github" / "workflows" / f"engine-{name}.yml" for name in ("build", "fix")}


def load(path):
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def text_of(job):
    return yaml.dump(job, sort_keys=False)


def step_index(job, needle):
    """Index of the first step whose name, uses or run contains `needle`."""
    for i, step in enumerate(job["steps"]):
        if needle in " ".join(str(step.get(k, "")) for k in ("name", "uses", "run")) or needle in str((step.get("with") or {}).get("script", "")):
            return i
    raise AssertionError(f"no step with '{needle}'")


class IsolationTests(unittest.TestCase):
    def each(self):
        return [(name, load(path)["jobs"]) for name, path in WORKFLOWS.items()]

    def test_job_layout(self):
        for _, jobs in self.each():
            self.assertEqual(set(jobs), {"stopped", "resolve", "announce", "fetch", "agent", "publish", "link"})
            self.assertEqual(jobs["publish"]["needs"], ["resolve", "announce", "agent"])
            self.assertEqual(jobs["link"]["needs"], ["resolve", "publish"])

    def test_agent_job_holds_no_token_and_cannot_write(self):
        for _, jobs in self.each():
            agent = jobs["agent"]
            self.assertEqual(set(agent["permissions"].values()), {"read"})
            body = text_of(agent)
            for forbidden in ("secrets.FACTORY_APP_PRIVATE_KEY", "secrets.JIRA", "JIRA_BASE_URL", "create-github-app-token", "permission-",
                              "steps.token", "app-token", "id-token", "publish.js", "set_status.js", "record_activity.js"):
                self.assertFalse(forbidden in body, f"the agent job must not reference {forbidden}")
            # The only secret the agent job may name besides the App id (a plain id, used to say whether the App exists) is the model key.
            secrets = set(re.findall(r"secrets\.([A-Z_]+)", body))
            self.assertLessEqual(secrets, {"ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "FACTORY_APP_ID"})

    def test_agent_never_publishes_or_writes_leg_files(self):
        for _, jobs in self.each():
            body = text_of(jobs["agent"])
            self.assertFalse("factory-pr-" in body)
            self.assertFalse("pr-${{ matrix.target.index }}.json" in body)
            uploads = [s for s in jobs["agent"]["steps"] if "upload-artifact" in str(s.get("uses", ""))]
            names = sorted(s["with"]["name"].split("-${{")[0] for s in uploads)
            self.assertEqual(len(names), 2)
            self.assertIn("factory-agent", names)
            agent_upload = next(s for s in uploads if s["with"]["name"].startswith("factory-agent-"))
            self.assertTrue(agent_upload["with"]["path"].endswith("/leg-out"))

    def test_agent_pack_step_runs_after_the_bundle_even_when_it_crashed(self):
        for _, jobs in self.each():
            agent = jobs["agent"]
            pack = step_index(agent, "export_leg.py")
            self.assertGreater(pack, step_index(agent, "runner.py"))
            self.assertIn("always()", agent["steps"][pack]["if"])

    def test_fetch_job_has_the_only_read_token_and_no_agent(self):
        for _, jobs in self.each():
            fetch = jobs["fetch"]
            self.assertEqual(fetch["permissions"], {})
            body = text_of(fetch)
            self.assertIn("permission-contents: read", body)
            self.assertNotIn("permission-contents: write", body)
            self.assertNotIn("runner.py", body)
            self.assertNotIn("JIRA_", body)

    def test_publish_job_never_runs_agent_code(self):
        for _, jobs in self.each():
            publish = jobs["publish"]
            body = text_of(publish)
            for forbidden in ("runner.py", "claude-code", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "npm install", "factory-run", "repo_commands", "setup-node"):
                self.assertFalse(forbidden in body, f"the publish job must not contain {forbidden}")
            self.assertFalse("factory-target" in body)

    def test_publish_job_takes_its_engine_from_the_default_branch_before_it_downloads_anything(self):
        for _, jobs in self.each():
            publish = jobs["publish"]
            checkout = step_index(publish, "actions/checkout")
            self.assertEqual(publish["steps"][checkout]["with"]["ref"], "${{ needs.resolve.outputs.base }}")
            stage = step_index(publish, "Stage the trusted engine")
            download = step_index(publish, "download-artifact")
            self.assertLess(checkout, stage)
            self.assertLess(stage, download)
            # the staged engine is copied from the checkout, never from the artifact
            self.assertNotIn("agent-leg", publish["steps"][stage]["run"])

    def test_publish_validates_before_it_checks_out_applies_and_publishes(self):
        for _, jobs in self.each():
            publish = jobs["publish"]
            order = [step_index(publish, n) for n in ("download-artifact", "verify_leg.py\" inspect", "Check out a clean copy",
                                                       "verify_leg.py\" apply", "publish.js")]
            self.assertEqual(order, sorted(order))
            self.assertEqual(len(set(order)), len(order))
            # a permission check before any token exists in the job
            self.assertLess(step_index(publish, "check-permission"), step_index(publish, "create-github-app-token"))

    def test_publish_takes_the_bundle_and_limits_from_trusted_sources(self):
        for _, jobs in self.each():
            publish = jobs["publish"]
            apply_step = publish["steps"][step_index(publish, "verify_leg.py\" apply")]
            env = apply_step["env"]
            self.assertIn("steps.config.outputs.config_json", env["BUNDLE"])
            self.assertEqual(env["OVERRIDES_PATH"], "${{ runner.temp }}/overrides")
            self.assertEqual(env["ENGINE_PATH"], "${{ runner.temp }}/engine")
            self.assertNotIn("steps.inspect.outputs.bundle", env["BUNDLE"])
            self.assertNotIn("PARENT_SHA", apply_step["run"])

    def test_checkout_of_the_target_is_clean_and_deep_enough_for_the_ancestor_check(self):
        for _, jobs in self.each():
            publish = jobs["publish"]
            step = publish["steps"][step_index(publish, "Check out a clean copy")]
            self.assertEqual(step["with"]["fetch-depth"], 0)
            self.assertIs(step["with"]["persist-credentials"], False)

    def test_link_reads_only_publish_artifacts(self):
        for _, jobs in self.each():
            link = jobs["link"]
            downloads = [s for s in link["steps"] if "download-artifact" in str(s.get("uses", ""))]
            self.assertEqual([d["with"]["pattern"] for d in downloads], ["factory-pr-${{ github.run_attempt }}-*"])
            self.assertIn("needs.publish.result", text_of(link))
            self.assertNotIn("needs.agent", text_of(link))

    def test_publish_uploads_the_leg_files_under_the_name_link_expects(self):
        for _, jobs in self.each():
            uploads = [s for s in jobs["publish"]["steps"] if "upload-artifact" in str(s.get("uses", ""))]
            self.assertEqual([u["with"]["name"] for u in uploads], ["factory-pr-${{ github.run_attempt }}-${{ matrix.target.index }}"])

    def test_every_step_reference_points_at_an_earlier_step_and_every_needs_reference_at_a_needed_job(self):
        for name, jobs in self.each():
            for job_name, job in jobs.items():
                seen = set()
                needs = job.get("needs", [])
                needs = [needs] if isinstance(needs, str) else needs
                for step in job.get("steps", []):
                    body = yaml.dump({k: v for k, v in step.items() if k != "id"}, sort_keys=False)
                    for ref in set(re.findall(r"steps\.([A-Za-z0-9_-]+)\.", body)):
                        self.assertIn(ref, seen, f"{name}:{job_name}: step '{step.get('name')}' uses steps.{ref} before it exists")
                    if "id" in step:
                        seen.add(step["id"])
                body = text_of({k: v for k, v in job.items() if k != "steps"}) + text_of(job.get("steps", []))
                for ref in set(re.findall(r"needs\.([A-Za-z0-9_-]+)\.", body)):
                    self.assertIn(ref, needs, f"{name}:{job_name}: uses needs.{ref} without needing it")

    def test_stop_line_guards_are_kept(self):
        for _, jobs in self.each():
            self.assertEqual(jobs["stopped"]["if"], "vars.FACTORY_STOP != ''")
            self.assertEqual(jobs["resolve"]["if"], "vars.FACTORY_STOP == ''")
            for name in ("announce", "fetch", "agent", "publish"):
                self.assertIn("needs.resolve.outputs.skip == 'false'", jobs[name]["if"])


class ReviewIsolationTests(unittest.TestCase):
    """engine-review.yml (ADR-032, ISSUES #49): a trusted `fetch` job holds the read-only App token and hands the pull
    request over as a tarball; the `agent` job references no App key and no token."""

    @classmethod
    def setUpClass(cls):
        cls.path = ROOT / ".github" / "workflows" / "engine-review.yml"
        cls.jobs = load(cls.path)["jobs"]

    def test_job_layout_and_stop_line(self):
        self.assertEqual(set(self.jobs), {"stopped", "fetch", "agent", "publish"})
        self.assertEqual(self.jobs["stopped"]["if"], "vars.FACTORY_STOP != ''")
        self.assertEqual(self.jobs["fetch"]["if"], "vars.FACTORY_STOP == ''")
        self.assertNotIn("needs", self.jobs["fetch"])
        self.assertEqual(self.jobs["agent"]["needs"], "fetch")
        self.assertEqual(self.jobs["publish"]["needs"], ["fetch", "agent"])
        self.assertIn("needs.fetch.result != 'skipped'", self.jobs["publish"]["if"])

    def test_agent_job_references_no_app_key_no_token_and_no_jira(self):
        agent = self.jobs["agent"]
        self.assertEqual(set(agent["permissions"].values()), {"read"})
        body = text_of(agent)
        for forbidden in ("create-github-app-token", "FACTORY_APP", "JIRA", "github.token", "GITHUB_TOKEN", "github-token", "steps.app", "steps.token",
                          "app-token", "permission-", "id-token", "HAS_APP", "publish.js", "set_status.js", "record_activity.js"):
            self.assertFalse(forbidden in body, f"the review agent job must not reference {forbidden}")
        self.assertEqual(set(re.findall(r"secrets\.([A-Z_]+)", body)), {"ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"})

    def test_fetch_job_has_the_read_token_only_and_no_agent(self):
        fetch = self.jobs["fetch"]
        self.assertEqual(set(fetch["permissions"].values()), {"read"})
        body = text_of(fetch)
        self.assertIn("permission-contents: read", body)
        self.assertNotIn("permission-contents: write", body)
        for forbidden in ("runner.py", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "JIRA_", "npm install", "setup-node"):
            self.assertNotIn(forbidden, body, forbidden)
        # the key is only in the token step's `with:`
        for step in fetch["steps"]:
            if "create-github-app-token" not in str(step.get("uses", "")):
                self.assertNotIn("FACTORY_APP_PRIVATE_KEY", yaml.dump(step))
        upload = fetch["steps"][step_index(fetch, "upload-artifact")]
        self.assertEqual(upload["with"]["name"], "factory-review-input-${{ github.run_attempt }}")

    def test_agent_unpacks_the_input_then_wipes_what_the_pull_request_brings_before_the_agent_runs(self):
        agent = self.jobs["agent"]
        download = step_index(agent, "download-artifact")
        self.assertEqual(agent["steps"][download]["with"]["name"], "factory-review-input-${{ github.run_attempt }}")
        order = [download, step_index(agent, "Unpack the review input"), step_index(agent, "Drop what the pull request must not bring"),
                 step_index(agent, "runner.py")]
        self.assertEqual(order, sorted(order))
        self.assertEqual(len(set(order)), len(order))
        wipe = agent["steps"][order[2]]["run"]
        for target in ("pr-head/bundles/review", "pr-head/.claude", "pr-head/.mcp.json", "$GITHUB_WORKSPACE/.claude", "$GITHUB_WORKSPACE/.mcp.json"):
            self.assertIn(target, wipe)
        # the engine is staged from the default-branch checkout, never from the pull request
        self.assertLess(step_index(agent, "Stage the trusted engine"), download)
        self.assertEqual(agent["steps"][step_index(agent, "actions/checkout")]["with"]["ref"], "${{ github.event.repository.default_branch }}")
        # the pack step still runs after the bundle even when it crashed
        pack = step_index(agent, "agent_artifact.py")
        self.assertGreater(pack, step_index(agent, "runner.py"))
        self.assertIn("always()", agent["steps"][pack]["if"])

    def test_every_step_reference_points_at_an_earlier_step_and_every_needs_reference_at_a_needed_job(self):
        for job_name, job in self.jobs.items():
            seen = set()
            needs = job.get("needs", [])
            needs = [needs] if isinstance(needs, str) else needs
            for step in job.get("steps", []):
                body = yaml.dump({k: v for k, v in step.items() if k != "id"}, sort_keys=False)
                for ref in set(re.findall(r"steps\.([A-Za-z0-9_-]+)\.", body)):
                    self.assertIn(ref, seen, f"{job_name}: step '{step.get('name')}' uses steps.{ref} before it exists")
                if "id" in step:
                    seen.add(step["id"])
            body = text_of({k: v for k, v in job.items() if k != "steps"}) + text_of(job.get("steps", []))
            for ref in set(re.findall(r"needs\.([A-Za-z0-9_-]+)\.", body)):
                self.assertIn(ref, needs, f"{job_name}: uses needs.{ref} without needing it")


if __name__ == "__main__":
    unittest.main()
