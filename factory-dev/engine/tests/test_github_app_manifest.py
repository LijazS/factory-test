"""The GitHub App manifest and permissions.md must agree: every permission and event in manifest.json is explained there."""
import json
import re
import unittest
from pathlib import Path

APP = Path(__file__).resolve().parents[2] / "github-app"
LEVELS = {"read", "write"}


class GitHubAppManifestTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.manifest = json.loads((APP / "manifest.json").read_text(encoding="utf-8"))
        cls.doc = (APP / "permissions.md").read_text(encoding="utf-8")

    def rows(self, section):
        """{name: level} for the table rows of one section ("Repository permissions" or "Events")
        whose first cell is a backticked name. The same word (issues) can be a permission and an event."""
        _, _, rest = self.doc.partition(f"## {section}")
        body = rest.split("\n## ")[0]
        found = {}
        for line in body.splitlines():
            if not line.startswith("|"):
                continue
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            m = re.fullmatch(r"`([a-z_]+)`", cells[0])
            if m:
                found[m.group(1)] = cells[1] if len(cells) > 1 else None
        return found

    def test_manifest_is_private_and_has_the_basics(self):
        for key in ("name", "url", "description", "default_permissions", "default_events"):
            self.assertIn(key, self.manifest)
        # the dashboard sign-in and the setup wizard are gone: nothing in the manifest exists only for them
        for gone in ("redirect_url", "callback_urls", "request_oauth_on_install"):
            self.assertNotIn(gone, self.manifest)
        self.assertNotIn("sign in", self.manifest["description"].lower())
        self.assertIs(self.manifest["public"], False)

    def test_minimum_permissions(self):
        self.assertEqual(
            self.manifest["default_permissions"],
            {
                "metadata": "read", "contents": "write", "pull_requests": "write", "issues": "write", "checks": "write", "actions": "write",
                "security_events": "read", "vulnerability_alerts": "read", "variables": "write", "pages": "write", "workflows": "write",
            },
        )
        # ADR-038: never repository administration, secrets or members.
        for forbidden in ("administration", "secrets", "members"):
            self.assertNotIn(forbidden, self.manifest["default_permissions"])
        self.assertEqual(
            self.manifest["default_events"],
            ["issues", "issue_comment", "pull_request", "pull_request_review", "check_suite"],
        )

    def test_every_permission_is_documented_with_its_level(self):
        rows = self.rows("Repository permissions")
        for name, level in self.manifest["default_permissions"].items():
            with self.subTest(permission=name):
                self.assertIn(level, LEVELS)
                self.assertIn(name, rows, f"{name} is in manifest.json but not in permissions.md")
                self.assertEqual(rows[name], level, f"permissions.md says {rows[name]} for {name}, manifest.json says {level}")

    def test_every_event_is_documented(self):
        rows = self.rows("Events")
        for event in self.manifest["default_events"]:
            with self.subTest(event=event):
                self.assertIn(event, rows, f"{event} is in manifest.json but not in permissions.md")

    def test_documented_names_are_in_the_manifest(self):
        self.assertEqual(set(self.rows("Repository permissions")), set(self.manifest["default_permissions"]))
        self.assertEqual(set(self.rows("Events")), set(self.manifest["default_events"]))

    def test_the_example_manifest_is_the_same_as_the_real_one(self):
        example = json.loads((APP.parents[1] / "software-factory" / "examples" / "github-app-manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(example, self.manifest)
        for forbidden in ("administration", "secrets", "members", "statuses", "deployments", "environments"):
            self.assertNotIn(forbidden, example["default_permissions"])

    def test_each_adr_038_permission_is_requested_only_by_its_job(self):
        """permission-<name> on create-github-app-token appears only in the workflow that needs it (ADR-038)."""
        root = APP.parent.parent
        files = sorted((root / ".github" / "workflows").glob("*.yml")) + sorted((APP.parent / "template" / ".github" / "workflows").glob("*.yml"))
        expected = {
            "security-events": {"engine-sensors.yml", "engine-scan.yml"},
            "vulnerability-alerts": {"engine-sensors.yml", "engine-scan.yml"},
            "pages": {"engine-setup.yml"},
            "workflows": {"sync-engine.yml", "engine-migrate.yml"},  # engine-migrate: client-app token for workflow-file changes (round 4 T3)
            "variables": {"engine-command.yml"},  # /factory stop and resume-line write FACTORY_STOP with the client App token (ADR-041); the built-in token cannot
            "administration": set(),
        }
        for name, allowed in expected.items():
            asked = {f.name for f in files if re.search(rf"^\s*permission-{name}:", f.read_text(encoding="utf-8"), re.M)}
            with self.subTest(permission=name):
                self.assertEqual(asked, allowed)


if __name__ == "__main__":
    unittest.main()
