import hashlib
import io
import importlib
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE / "actions" / "sync-engine"))

sync = importlib.import_module("sync")

NOTES = """\
## Added
- New thing.

## Breaking
None

## Permission changes
- The App now needs `checks: write`.

## Template changes
None
"""


class VersionTest(unittest.TestCase):
    def test_parse(self):
        self.assertEqual(sync.parse_version("v1.4.0"), (1, 4, 0))
        self.assertEqual(sync.parse_version("1.10.2\n"), (1, 10, 2))
        for bad in ("", "v1", "1.2", "v1.2.3-rc1", "latest", None):
            with self.assertRaises(sync.SyncError):
                sync.parse_version(bad)

    def test_newer(self):
        self.assertTrue(sync.is_newer("v1.4.0", "v1.3.9"))
        self.assertTrue(sync.is_newer("v1.10.0", "v1.9.0"))   # numbers, not text
        self.assertTrue(sync.is_newer("v2.0.0", "v1.99.99"))
        self.assertFalse(sync.is_newer("v1.4.0", "v1.4.0"))
        self.assertFalse(sync.is_newer("v1.3.0", "v1.4.0"))

    def test_empty_current_means_first_sync(self):
        self.assertTrue(sync.is_newer("v0.0.1", ""))
        self.assertTrue(sync.is_newer("v1.0.0", "  \n"))

    def test_bad_latest_is_an_error(self):
        with self.assertRaises(sync.SyncError):
            sync.is_newer("nightly", "v1.0.0")


class ChecksumTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.file = Path(self.tmp.name) / "factory-engine.tar.gz"
        self.file.write_bytes(b"engine bytes")
        self.good = hashlib.sha256(b"engine bytes").hexdigest()

    def test_parse_sums_handles_both_formats(self):
        text = f"{self.good}  factory-engine.tar.gz\n{'a' * 64} *dashboard.tar.gz\nnot a line\n{'B' * 64}  ./x.tar.gz\n"
        self.assertEqual(sync.parse_sums(text), {"factory-engine.tar.gz": self.good, "dashboard.tar.gz": "a" * 64, "x.tar.gz": "b" * 64})

    def test_match(self):
        self.assertEqual(sync.verify_checksum(self.file, f"{self.good}  factory-engine.tar.gz\n", "factory-engine.tar.gz"), self.good)

    def test_mismatch_fails(self):
        with self.assertRaises(sync.SyncError) as ctx:
            sync.verify_checksum(self.file, f"{'0' * 64}  factory-engine.tar.gz\n", "factory-engine.tar.gz")
        self.assertIn("mismatch", str(ctx.exception))

    def test_missing_entry_fails(self):
        with self.assertRaises(sync.SyncError) as ctx:
            sync.verify_checksum(self.file, f"{self.good}  other.tar.gz\n", "factory-engine.tar.gz")
        self.assertIn("no entry", str(ctx.exception))

    def test_empty_sums_file_fails(self):
        with self.assertRaises(sync.SyncError):
            sync.verify_checksum(self.file, "", "factory-engine.tar.gz")


class PrBodyTest(unittest.TestCase):
    def test_flags_only_sections_with_content(self):
        self.assertEqual(sync.flags(NOTES), ["Permission changes"])

    def test_flags_both(self):
        notes = "## Breaking\n- `factory.yml` drops `old_key`.\n\n## Permission changes\n- new one\n"
        self.assertEqual(sync.flags(notes), ["Permission changes", "Breaking"])

    def test_none_in_any_spelling_is_not_a_flag(self):
        for text in ("None", "none.", "- None", "n/a", "_None_", "**None**", ""):
            notes = f"## Breaking\n{text}\n\n## Permission changes\n{text}\n"
            self.assertEqual(sync.flags(notes), [], text)

    def test_heading_level_and_case_do_not_matter(self):
        self.assertEqual(sync.flags("### BREAKING changes\n- x\n"), ["Breaking"])
        self.assertEqual(sync.flags("# permission changes\n- x\n"), ["Permission changes"])

    def test_no_notes(self):
        self.assertEqual(sync.flags(""), [])
        self.assertEqual(sync.flags(None), [])
        self.assertEqual(sync.flags("Just a sentence, no headings."), [])

    def test_body_flags_and_notes(self):
        body = sync.pr_body("v1.3.0", "v1.4.0", NOTES, "abc123")
        self.assertIn("from v1.3.0 to v1.4.0", body)
        self.assertIn("**Permission changes:**", body)
        self.assertNotIn("**Breaking:**", body)
        self.assertIn("sha256 `abc123`", body)
        self.assertIn("## Release notes", body)
        self.assertIn("New thing.", body)

    def test_body_without_flags_has_no_warning_block(self):
        body = sync.pr_body("v1.3.0", "v1.3.1", "## Fixed\n- a bug\n", "abc")
        self.assertNotIn("Read before merging", body)
        self.assertIn("a bug", body)

    def test_body_with_no_notes_or_no_current_version(self):
        body = sync.pr_body("", "v1.0.0", "", "abc")
        self.assertIn("from no version to v1.0.0", body)
        self.assertIn("No release notes.", body)


class ExtractTest(unittest.TestCase):
    def make_tar(self, tmp, entries):
        path = Path(tmp) / "a.tar.gz"
        with tarfile.open(path, "w:gz") as tar:
            for name, data in entries:
                info = tarfile.TarInfo(name)
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
        return path

    def test_extracts_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            tar = self.make_tar(tmp, [("./VERSION", b"v1.0.0\n"), ("actions/x/a.txt", b"hi")])
            sync.safe_extract(tar, Path(tmp) / "out")
            self.assertEqual((Path(tmp) / "out/VERSION").read_text(), "v1.0.0\n")
            self.assertEqual((Path(tmp) / "out/actions/x/a.txt").read_text(), "hi")

    def test_refuses_paths_outside_the_folder(self):
        with tempfile.TemporaryDirectory() as tmp:
            for name in ("../evil.txt", "/tmp/evil.txt", "a/../../evil.txt"):
                tar = self.make_tar(tmp, [(name, b"x")])
                with self.assertRaises(sync.SyncError, msg=name):
                    sync.safe_extract(tar, Path(tmp) / "out")
            self.assertFalse((Path(tmp) / "evil.txt").exists())

    def test_refuses_links(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "l.tar.gz"
            with tarfile.open(path, "w:gz") as tar:
                info = tarfile.TarInfo("link")
                info.type = tarfile.SYMTYPE
                info.linkname = "/etc/passwd"
                tar.addfile(info)
            with self.assertRaises(sync.SyncError):
                sync.safe_extract(path, Path(tmp) / "out")


class ReplaceTreeTest(unittest.TestCase):
    def test_keeps_git_and_swaps_everything_else(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo, new = Path(tmp) / "repo", Path(tmp) / "new"
            (repo / ".git").mkdir(parents=True)
            (repo / ".git/HEAD").write_text("ref")
            (repo / "old.txt").write_text("old")
            (repo / "dir").mkdir()
            (repo / "dir/gone.txt").write_text("gone")
            (new / "dir").mkdir(parents=True)
            (new / "dir/kept.txt").write_text("new")
            (new / "VERSION").write_text("v2.0.0\n")
            sync.replace_tree(repo, new)
            names = sorted(p.relative_to(repo).as_posix() for p in repo.rglob("*") if p.is_file())
            self.assertEqual(names, [".git/HEAD", "VERSION", "dir/kept.txt"])


if __name__ == "__main__":
    unittest.main()
