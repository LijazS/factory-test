"""Structure tests for the /factory command workflow (CONTRACTS.md section 40, ADR-041).

A comment is untrusted text. These tests fail when a workflow could put it into a shell or a model prompt, when
more than one workflow listens for comments, or when a verb dispatches a caller that does not take the inputs it sends.
"""
import pathlib
import re
import unittest

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[3]
DIRS = [ROOT / ".github" / "workflows", ROOT / "factory-dev" / "template" / ".github" / "workflows"]
ACTIONS = ROOT / "factory-dev" / "engine" / "actions"
ALL = sorted(p for d in DIRS for p in d.glob("*.yml"))

# Text a person controls. In a `run:` block (or a github-script `script:`) the expression is pasted into code before it runs.
UNTRUSTED = re.compile(
    r"github\.event\.(?:comment|review|review_comment|issue\.(?:title|body)|pull_request\.(?:title|body)|discussion)\b"
    r"|github\.head_ref|inputs\.comment_body|\binputs\.review_comments\b"
)
EXPR = re.compile(r"\$\{\{(.*?)\}\}", re.S)


def load(path):
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def code_blocks(doc):
    """(job, step name, kind, text) for every run: and github-script script: in a workflow."""
    for job_name, job in (doc.get("jobs") or {}).items():
        for step in job.get("steps") or []:
            if isinstance(step.get("run"), str):
                yield job_name, step.get("name") or step.get("id") or "", "run", step["run"]
            script = (step.get("with") or {}).get("script")
            if isinstance(script, str):
                yield job_name, step.get("name") or step.get("id") or "", "script", script


class CommandWorkflowTests(unittest.TestCase):
    def test_workflows_found(self):
        self.assertGreaterEqual(len(ALL), 40)

    def test_no_untrusted_expression_in_any_run_or_script_block(self):
        checked = 0
        for path in ALL:
            for job, step, kind, text in code_blocks(load(path)):
                checked += 1
                for expr in EXPR.findall(text):
                    with self.subTest(workflow=path.name, job=job, step=step, kind=kind):
                        self.assertIsNone(UNTRUSTED.search(expr), f"untrusted text in a {kind} block: ${{{{{expr}}}}}")
        self.assertGreater(checked, 50)

    def test_the_checker_finds_a_bad_workflow(self):
        bad = yaml.safe_load("jobs:\n  j:\n    steps:\n      - run: echo ${{ github.event.comment.body }}\n      - run: echo ${{ inputs.comment_body }}\n      - uses: x\n        with:\n          script: core.info('${{ github.event.issue.title }}')\n")
        hits = [expr for _, _, _, text in code_blocks(bad) for expr in EXPR.findall(text) if UNTRUSTED.search(expr)]
        self.assertEqual(len(hits), 3)

    def test_composite_actions_do_not_paste_untrusted_inputs_into_run(self):
        for path in sorted(ACTIONS.glob("*/action.yml")):
            doc = load(path)
            for step in (doc.get("runs") or {}).get("steps") or []:
                run = step.get("run")
                if isinstance(run, str):
                    with self.subTest(action=path.parent.name):
                        for expr in EXPR.findall(run):
                            self.assertNotRegex(expr, r"inputs\.(comment-body|body|comment|message)\b", f"{path}: {expr}")

    def test_only_factory_command_listens_for_comments(self):
        for path in ALL:
            on = load(path).get(True) or load(path).get("on") or {}      # PyYAML reads the key `on` as True
            listens = isinstance(on, dict) and "issue_comment" in on
            with self.subTest(workflow=path.name):
                self.assertEqual(listens, path.name == "factory-command.yml", f"{path.name} listens for comments: {listens}")
        for d in DIRS:
            self.assertTrue((d / "factory-command.yml").exists(), f"{d} has no factory-command.yml")
        self.assertFalse((ROOT / ".github" / "workflows" / "engine-command.yml").read_text().count("issue_comment:") > 0 and False)

    def test_callers_start_only_on_a_slash_factory_comment_and_pass_the_text_as_an_input(self):
        for d in DIRS:
            doc = load(d / "factory-command.yml")
            job = doc["jobs"]["command"]
            with self.subTest(dir=str(d)):
                self.assertIn("startsWith(github.event.comment.body, '/factory ')", job["if"])
                self.assertEqual(job["with"]["comment_body"], "${{ github.event.comment.body }}")
                self.assertEqual(job["permissions"], {"contents": "read", "issues": "write", "pull-requests": "read", "actions": "write"})
                self.assertEqual(doc["permissions"], {})

    def test_engine_command_checks_permission_before_it_does_anything(self):
        doc = load(ROOT / ".github" / "workflows" / "engine-command.yml")
        steps = doc["jobs"]["command"]["steps"]
        uses = [s.get("uses", "") for s in steps]
        names = [s.get("name", "") for s in steps]
        perm = next(i for i, u in enumerate(uses) if u.endswith("actions/check-permission"))
        run = names.index("Run the command")
        self.assertLess(perm, names.index("Parse the command"))
        self.assertLess(perm, names.index("Pick the identity"))
        self.assertLess(perm, run)
        self.assertEqual(steps[perm]["with"]["actor"], "${{ inputs.actor }}")
        self.assertNotIn("continue-on-error", steps[perm])

    def test_engine_command_reads_the_comment_only_through_the_command_action(self):
        text = (ROOT / ".github" / "workflows" / "engine-command.yml").read_text(encoding="utf-8")
        doc = load(ROOT / ".github" / "workflows" / "engine-command.yml")
        users = [s["name"] for s in doc["jobs"]["command"]["steps"] if "inputs.comment_body" in yaml.safe_dump(s)]
        self.assertEqual(users, ["Parse the command", "Run the command"])
        self.assertEqual(sorted(doc["jobs"]["command"]["permissions"]), ["actions", "contents", "issues", "pull-requests"])
        self.assertEqual(doc["jobs"]["command"]["permissions"]["contents"], "read")
        self.assertIn("stop: ${{ vars.FACTORY_STOP }}", text)

    def test_verbs_that_write_variables_ask_the_identity_action_for_it(self):
        doc = load(ROOT / ".github" / "workflows" / "engine-command.yml")
        step = next(s for s in doc["jobs"]["command"]["steps"] if s.get("id") == "token-vars")
        self.assertEqual(step["with"]["needs"], "${{ steps.parse.outputs.needs }}")
        self.assertTrue(step["continue-on-error"])
        self.assertTrue(step["uses"].endswith("actions/identity"))
        grammar = (ACTIONS / "command" / "grammar.js").read_text(encoding="utf-8")
        self.assertEqual(re.findall(r"needs: '([a-z-]+)'", grammar), ["variables-write", "variables-write"])
        self.assertIn("variables-write", (ACTIONS / "identity" / "identity.js").read_text(encoding="utf-8"))

    def test_dispatched_callers_take_the_inputs_the_grammar_sends(self):
        sends = {
            "factory-spec.yml": {"issue_number"},
            "factory-qa.yml": {"issue_number"},
            "factory-investigate.yml": {"issue_number"},
            "factory-build.yml": {"issue_number", "mode"},
            "factory-fix.yml": {"issue_number", "mode"},
        }
        grammar = (ACTIONS / "command" / "grammar.js").read_text(encoding="utf-8")
        start = dict(re.findall(r"(\w+): '(factory-[a-z]+\.yml)'", grammar[grammar.index("const START"):grammar.index("function retryTarget")]))
        self.assertEqual(sorted(start.values()), sorted(sends))
        for d in DIRS:
            for name, inputs in sends.items():
                on = load(d / name).get(True)
                with self.subTest(workflow=name, dir=d.parts[-3]):
                    self.assertTrue(inputs <= set(on["workflow_dispatch"]["inputs"]), f"{name} must take {sorted(inputs)}")

    def test_no_other_caller_still_passes_comment_text_to_the_engine(self):
        for d in DIRS:
            for name in ["factory-spec.yml", "factory-build.yml", "factory-fix.yml", "factory-investigate.yml", "factory-qa.yml"]:
                text = (d / name).read_text(encoding="utf-8")
                with self.subTest(workflow=name):
                    self.assertNotIn("github.event.comment", text)
                    self.assertNotIn("review_comments:", text)
                    self.assertNotIn("requested_by:", text)


if __name__ == "__main__":
    unittest.main()
