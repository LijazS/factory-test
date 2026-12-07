import importlib
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "factory-dev" / "scripts"))

release_notes = importlib.import_module("release_notes")

LOG = """\
# Changelog

## [Unreleased]

### Added
- Next thing.

## [1.4.0] - 2026-12-10

### Added
- A feature.

### Permission changes
None

## [1.3.1] - 2026-12-01

### Fixed
- A bug.

## [1.3.0] - 2026-11-20
"""


class ReleaseNotesTest(unittest.TestCase):
    def test_picks_the_section_for_the_tag(self):
        body = release_notes.section(LOG, "v1.4.0")
        self.assertIn("A feature.", body)
        self.assertIn("### Permission changes", body)
        self.assertNotIn("A bug.", body)
        self.assertNotIn("Next thing.", body)

    def test_tag_with_or_without_v(self):
        self.assertEqual(release_notes.section(LOG, "1.3.1"), release_notes.section(LOG, "v1.3.1"))
        self.assertIn("A bug.", release_notes.section(LOG, "1.3.1"))

    def test_missing_or_empty_section_is_none(self):
        self.assertIsNone(release_notes.section(LOG, "v9.9.9"))
        self.assertIsNone(release_notes.section(LOG, "v1.3.0"))     # heading with no body

    def test_unreleased_is_not_a_version(self):
        self.assertIsNone(release_notes.section(LOG, "unreleased"))
        self.assertIsNone(release_notes.section(LOG, "v1.4"))

    def test_plain_v_heading(self):
        self.assertEqual(release_notes.section("## v2.0.0\n- x\n", "v2.0.0"), "- x")

    def test_repo_changelog_has_unreleased_with_the_standard_headings(self):
        text = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
        self.assertIn("## [Unreleased]", text)
        for heading in ("Added", "Changed", "Fixed", "Breaking", "Permission changes", "Template changes"):
            self.assertIn(f"### {heading}", text)


if __name__ == "__main__":
    unittest.main()
