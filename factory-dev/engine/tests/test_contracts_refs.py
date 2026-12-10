"""CONTRACTS.md headings are unique, and every "CONTRACTS.md section N" reference in factory-dev and .github points at one."""
import re
import unittest
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
ROOT = ENGINE.parents[1]
HEADING = re.compile(r"^## (\d+[a-z]?)\.", re.M)
REF = re.compile(r"CONTRACTS(?:\.md)?[ ,]+(?:section|§)\s*(\d+[a-z]?)(?![\d])")
SKIP_DIRS = {"node_modules", "__pycache__", ".git"}
SUFFIXES = {".js", ".mjs", ".py", ".yml", ".yaml", ".json", ".md", ".sh", ".html"}


def source_files():
    for base in (ROOT / "factory-dev", ROOT / ".github"):
        for path in base.rglob("*"):
            if path.is_file() and path.suffix in SUFFIXES and not (set(path.parts) & SKIP_DIRS) and path.name != Path(__file__).name:
                yield path


class ContractsRefs(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.headings = HEADING.findall((ENGINE / "CONTRACTS.md").read_text(encoding="utf-8"))

    def test_headings_are_unique(self):
        dupes = sorted({h for h in self.headings if self.headings.count(h) > 1})
        self.assertEqual(dupes, [], f"duplicate CONTRACTS.md section number(s): {dupes}")
        self.assertGreater(len(self.headings), 30)

    def test_every_reference_points_at_an_existing_section(self):
        bad = []
        for path in source_files():
            text = path.read_text(encoding="utf-8", errors="replace")
            for m in REF.finditer(text):
                if m.group(1) not in self.headings:
                    bad.append(f"{path.relative_to(ROOT)}: section {m.group(1)}")
        self.assertEqual(bad, [])

    def test_the_rewired_references_name_the_right_topic(self):
        """Snapshot code points at the snapshot section and command code at the command section (the numbers moved once)."""
        text = (ENGINE / "CONTRACTS.md").read_text(encoding="utf-8")
        self.assertRegex(text, r"## 42\. Snapshot")
        self.assertRegex(text, r"## 43\. Command workflow")
        for rel, number in (("actions/snapshot/build_snapshot.py", "42"), ("schemas/snapshot.schema.json", "42"), ("actions/command/command.js", "43"),
                            ("actions/command/grammar.js", "43"), ("actions/command/action.yml", "43"), ("tests/test_snapshot.py", "42"), ("tests/command.test.js", "43")):
            head = "\n".join((ENGINE / rel).read_text(encoding="utf-8").splitlines()[:4])
            self.assertIn(number, head, rel)
            self.assertRegex(head, r"(?:CONTRACTS(?:\.md)?\s+(?:section|§)\s*|§)" + number, rel)


if __name__ == "__main__":
    unittest.main()
