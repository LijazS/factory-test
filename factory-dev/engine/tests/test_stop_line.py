"""Stop the line (CONTRACTS.md section 36): every engine workflow must honour vars.FACTORY_STOP.

A new engine-*.yml that forgets the guard fails here.
"""
import pathlib
import unittest

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[3]
WORKFLOWS = sorted((ROOT / ".github" / "workflows").glob("engine-*.yml"))
# These keep reading when the line is stopped (like paused mode): they pass FACTORY_STOP to their script instead.
# engine-pages only reads and publishes the dashboard, which must show the stop banner. engine-command must still accept
# "/factory resume-line" while stopped; its script refuses every other verb then.
READ_ONLY = {
    "engine-reconcile.yml": "stop: ${{ vars.FACTORY_STOP }}",
    "engine-sensors.yml": "FACTORY_STOP: ${{ vars.FACTORY_STOP }}",
    "engine-pages.yml": "FACTORY_STOP: ${{ vars.FACTORY_STOP }}",
    "engine-command.yml": "stop: ${{ vars.FACTORY_STOP }}",
}


def load(path):
    return yaml.safe_load(path.read_text(encoding="utf-8"))


class StopLineTests(unittest.TestCase):
    def test_workflows_found(self):
        self.assertGreaterEqual(len(WORKFLOWS), 18)

    def test_every_first_job_checks_factory_stop(self):
        for path in WORKFLOWS:
            with self.subTest(workflow=path.name):
                jobs = load(path)["jobs"]
                roots = {name: job for name, job in jobs.items() if "needs" not in job}
                self.assertTrue(roots, "no first job")
                if path.name in READ_ONLY:
                    self.assertIn("vars.FACTORY_STOP", path.read_text(encoding="utf-8"))
                    continue
                for name, job in roots.items():
                    if name == "stopped":
                        self.assertEqual(job.get("if"), "vars.FACTORY_STOP != ''")
                        continue
                    self.assertEqual(str(job.get("if", "")).strip(), "vars.FACTORY_STOP == ''", f"first job '{name}' must start with the stop guard")

    def test_later_jobs_wait_for_a_guarded_job(self):
        for path in WORKFLOWS:
            if path.name in READ_ONLY:
                continue
            with self.subTest(workflow=path.name):
                jobs = load(path)["jobs"]
                for name, job in jobs.items():
                    if name == "stopped" or "needs" not in job:
                        continue
                    needs = job["needs"] if isinstance(job["needs"], list) else [job["needs"]]
                    self.assertTrue(needs, name)
                    # always() would run the job even when its needs were skipped, so it must test an output of a needed job.
                    condition = str(job.get("if", ""))
                    if "always()" in condition:
                        self.assertIn("needs.", condition, f"job '{name}' uses always() without checking a needed job")

    def test_a_stopped_run_shows_a_warning_and_a_summary(self):
        for path in WORKFLOWS:
            if path.name in READ_ONLY:
                continue
            with self.subTest(workflow=path.name):
                text = "\n".join(str(step.get("run", "")) for step in load(path)["jobs"]["stopped"]["steps"])
                self.assertIn("::warning::", text)
                self.assertNotIn("::notice::", text)
                self.assertIn("$GITHUB_STEP_SUMMARY", text)
                self.assertIn("Factory stopped: FACTORY_STOP=", text)

    def test_read_only_workflows_pass_the_variable_to_their_script(self):
        for name, line in READ_ONLY.items():
            with self.subTest(workflow=name):
                text = (ROOT / ".github" / "workflows" / name).read_text(encoding="utf-8")
                self.assertIn(line, text)


if __name__ == "__main__":
    unittest.main()
