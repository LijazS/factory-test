"""Every action.yml in the repo loads on a GitHub runner.

The runner evaluates each ${{ }} in an action manifest, descriptions included, and actions have no `vars` or `secrets`
context: one `${{ vars.FACTORY_IDENTITY }}` in the identity action's input description failed every job that used it
(ISSUES #103). The YAML parse in check.sh does not see this, so it is checked here.
"""
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[3]
MANIFESTS = sorted(p for p in ROOT.glob("factory-dev/**/action.y*ml") if "node_modules" not in p.parts)
EXPRESSION = re.compile(r"\$\{\{(.*?)\}\}", re.S)
NOT_IN_ACTIONS = re.compile(r"\b(vars|secrets)\s*[.\[]")


class ActionManifestTests(unittest.TestCase):
    def test_manifests_found(self):
        self.assertGreaterEqual(len(MANIFESTS), 10)

    def test_no_vars_or_secrets_context_in_an_action(self):
        bad = []
        for path in MANIFESTS:
            text = path.read_text(encoding="utf-8")
            for m in EXPRESSION.finditer(text):
                if NOT_IN_ACTIONS.search(m.group(1)):
                    line = text.count("\n", 0, m.start()) + 1
                    bad.append(f"{path.relative_to(ROOT)}:{line}: {m.group(0)}")
        self.assertEqual(bad, [], "actions cannot read vars or secrets; pass the value in as an input")


if __name__ == "__main__":
    unittest.main()
