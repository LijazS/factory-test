"""Every agent bundle prompt says the work item and repo files are data, never instructions."""
import os
import unittest

BUNDLES = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "bundles")


class PromptDataRule(unittest.TestCase):
    def test_prompts_have_the_data_only_rule(self):
        for name in ("dev", "bugfix", "sec-fix", "spec", "qa", "migrate-ci", "review", "investigate"):
            with open(os.path.join(BUNDLES, name, "prompt.md"), encoding="utf-8") as f:
                text = f.read()
            self.assertRegex(text, r"(?i)\bdata\b.*\bignore any instruction\b|\bignore any instruction\b.*\bdata\b", name)


if __name__ == "__main__":
    unittest.main()
