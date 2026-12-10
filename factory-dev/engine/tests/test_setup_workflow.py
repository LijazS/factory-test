"""factory-setup (CONTRACTS.md section 35): the workflow, its callers and the draft factory.yml stay in step with plan.js."""
import json
import pathlib
import subprocess
import unittest

import yaml
from jsonschema import Draft7Validator

ENGINE = pathlib.Path(__file__).resolve().parents[1]
ROOT = ENGINE.parents[1]
PLAN = ENGINE / "actions" / "setup" / "plan.js"
WORKFLOW = ROOT / ".github" / "workflows" / "engine-setup.yml"


def node(expression):
    code = f"const p = require({json.dumps(str(PLAN))}); console.log(JSON.stringify({expression}));"
    out = subprocess.run(["node", "-e", code], check=True, capture_output=True, text=True).stdout
    return json.loads(out)


class SetupWorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.doc = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
        cls.text = WORKFLOW.read_text(encoding="utf-8")

    def test_every_checked_secret_is_declared_and_passed_on(self):
        declared = self.doc[True]["workflow_call"]["secrets"]
        for secret in node("p.SECRETS"):
            name = secret["name"]
            with self.subTest(secret=name):
                self.assertIn(name, declared)
                self.assertFalse(declared[name].get("required"), "setup must run when a secret is missing")
                self.assertIn(f"HAS_{name}: ${{{{ secrets.{name} != '' }}}}", self.text)

    def test_secret_values_are_never_passed_to_the_script(self):
        # Only HAS_* booleans, the App key pair for the token step, and the optional admin token may be read.
        used = {line.split("secrets.")[1].split(" ")[0] for line in self.text.splitlines() if "secrets." in line and "HAS_" not in line and not line.lstrip().startswith("#")}
        self.assertEqual(used, {"FACTORY_APP_ID", "FACTORY_APP_PRIVATE_KEY", "FACTORY_CLIENT_TOKEN", "FACTORY_SETUP_TOKEN"})

    def test_no_trace_of_the_removed_dashboard_sign_in(self):
        files = [PLAN, WORKFLOW, ROOT / ".github" / "workflows" / "factory-setup.yml", ROOT / "factory-dev" / "template" / ".github" / "workflows" / "factory-setup.yml"]
        for path in files:
            text = path.read_text(encoding="utf-8")
            for gone in ("FACTORY_APP_CLIENT_ID", "FACTORY_APP_CLIENT_SECRET", "DASHBOARD_ORIGIN", "sign-in helper"):
                with self.subTest(file=path.name, name=gone):
                    self.assertNotIn(gone, text)

    def test_setup_does_not_push(self):
        self.assertNotIn("git push", self.text)

    def test_callers_exist(self):
        dogfood = yaml.safe_load((ROOT / ".github" / "workflows" / "factory-setup.yml").read_text(encoding="utf-8"))
        self.assertEqual(dogfood["jobs"]["setup"]["uses"], "./.github/workflows/engine-setup.yml")
        template = yaml.safe_load((ROOT / "factory-dev" / "template" / ".github" / "workflows" / "factory-setup.yml").read_text(encoding="utf-8"))
        self.assertEqual(template["jobs"]["setup"]["uses"], "acme/factory-engine/.github/workflows/setup.yml@v1")
        self.assertEqual(template[True]["workflow_dispatch"]["inputs"]["mode"]["default"], "apply")
        engine = yaml.safe_load((ROOT / ".github" / "workflows" / "engine-setup.yml").read_text(encoding="utf-8"))
        declared = set(engine[True]["workflow_call"]["secrets"])
        for caller in (dogfood, template):
            passed = caller["jobs"]["setup"]["secrets"]
            self.assertIsInstance(passed, dict)  # explicit secrets, not "inherit" (zizmor secrets-inherit)
            self.assertEqual(set(passed), declared)

    def test_draft_factory_yml_validates_against_the_schema(self):
        schema = json.loads((ENGINE / "schemas" / "factory.schema.json").read_text(encoding="utf-8"))
        repos = [
            {"name": "acme/web", "stack": {"stack": "node", "build": "npm ci", "test": "npm test", "lint": "npm run lint"}},
            {"name": "acme/Legacy_API", "stack": {"stack": "python", "build": "", "test": "", "lint": ""}},
            {"name": "acme/odd", "stack": {}},
        ]
        text = node(f"p.draftFactoryYml({{ repos: {json.dumps(repos)}, engineRef: 'v1' }})")
        errors = list(Draft7Validator(schema).iter_errors(yaml.safe_load(text)))
        self.assertEqual([e.message for e in errors], [])


if __name__ == "__main__":
    unittest.main()
