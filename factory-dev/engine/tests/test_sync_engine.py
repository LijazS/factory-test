import base64
import hashlib
import io
import importlib
import json
import os
import sys
import tarfile
import tempfile
import unittest
import urllib.error
from unittest import mock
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


# ---- build attestation (security review finding 8) ----

DIGEST = hashlib.sha256(b"engine bytes").hexdigest()
UPSTREAM = "acme/lumen-factory"
TAG = "v1.4.0"


def statement(digest=DIGEST, repository=f"https://github.com/{UPSTREAM}", path=".github/workflows/release-engine.yml",
              ref=f"refs/tags/{TAG}", predicate_type="https://slsa.dev/provenance/v1"):
    return {"_type": "https://in-toto.io/Statement/v1", "predicateType": predicate_type,
            "subject": [{"name": "factory-engine.tar.gz", "digest": {"sha256": digest}}],
            "predicate": {"buildDefinition": {"externalParameters": {"workflow": {"ref": ref, "repository": repository, "path": path}}}}}


def attestation(**kw):
    payload = base64.b64encode(json.dumps(statement(**kw)).encode()).decode()
    return {"bundle": {"dsseEnvelope": {"payload": payload, "payloadType": "application/vnd.in-toto+json"}}}


class AttestationTest(unittest.TestCase):
    def problem(self, **kw):
        return sync.attestation_problem(sync.statement_of(attestation(**kw)), DIGEST, UPSTREAM, TAG)

    def test_matching_attestation(self):
        self.assertIsNone(self.problem())
        self.assertIn("release-engine.yml", sync.verify_attestations([attestation()], DIGEST, UPSTREAM, TAG))

    def test_repository_comparison_ignores_case_and_a_trailing_slash(self):
        self.assertIsNone(self.problem(repository=f"https://github.com/{UPSTREAM.upper()}/"))

    def test_other_repository_workflow_ref_digest_or_type_is_refused(self):
        self.assertIn("not acme/lumen-factory", self.problem(repository="https://github.com/evil/lumen-factory"))
        self.assertIn("not .github/workflows/release-engine.yml", self.problem(path=".github/workflows/other.yml"))
        self.assertIn("not refs/tags/v1.4.0", self.problem(ref="refs/heads/main"))
        self.assertIn("not refs/tags/v1.4.0", self.problem(ref="refs/tags/v1.3.0"))
        self.assertIn("different file", self.problem(digest="0" * 64))
        self.assertIn("predicate type", self.problem(predicate_type="https://example.com/other"))

    def test_unreadable_attestations_do_not_match(self):
        for bad in ({}, {"bundle": {}}, {"bundle": {"dsseEnvelope": {"payload": "!!!"}}}, {"bundle": {"dsseEnvelope": {"payload": base64.b64encode(b"[1]").decode()}}}):
            self.assertIsNone(sync.statement_of(bad))
            with self.assertRaises(sync.SyncError):
                sync.verify_attestations([bad], DIGEST, UPSTREAM, TAG)

    def test_one_matching_attestation_among_others_is_enough(self):
        sync.verify_attestations([attestation(path="x.yml"), attestation()], DIGEST, UPSTREAM, TAG)

    def test_no_attestations_given_fails(self):
        with self.assertRaises(sync.SyncError):
            sync.verify_attestations([], DIGEST, UPSTREAM, TAG)


class CheckAttestationTest(unittest.TestCase):
    def run_check(self, fetch, allow=False):
        return sync.check_attestation(UPSTREAM, DIGEST, TAG, "", allow, fetch=fetch)

    def test_verified(self):
        self.assertTrue(self.run_check(lambda *a: [attestation()]))

    def test_missing_attestation_fails_closed(self):
        def none(*a):
            raise sync.Unattested("GitHub has no attestation")
        with self.assertRaises(sync.SyncError) as ctx:
            self.run_check(none)
        self.assertIn("allow_unattested", str(ctx.exception))

    def test_allow_unattested_accepts_only_a_missing_attestation(self):
        def none(*a):
            raise sync.Unattested("API down")
        self.assertEqual(self.run_check(none, allow=True), "")
        with self.assertRaises(sync.SyncError):  # present but wrong: never accepted
            self.run_check(lambda *a: [attestation(repository="https://github.com/evil/x")], allow=True)

    def test_fetch_asks_the_rest_api_for_the_file_digest_and_maps_errors(self):
        seen = []

        def good(url, token="", **kw):
            seen.append((url, token))
            return json.dumps({"attestations": [attestation()]}).encode()
        with mock.patch.object(sync, "request", good):
            self.assertEqual(len(sync.fetch_attestations(UPSTREAM, DIGEST, "tok")), 1)
        self.assertEqual(seen, [(f"https://api.github.com/repos/{UPSTREAM}/attestations/sha256:{DIGEST}", "tok")])

        def http404(url, token="", **kw):
            raise sync.SyncError("GET x -> HTTP 404")

        def down(url, token="", **kw):
            raise urllib.error.URLError("no network")

        def empty(url, token="", **kw):
            return b'{"attestations": []}'

        def garbage(url, token="", **kw):
            return b"not json"
        for fake in (http404, down, empty, garbage):
            with mock.patch.object(sync, "request", fake):
                with self.assertRaises(sync.Unattested, msg=fake.__name__):
                    sync.fetch_attestations(UPSTREAM, DIGEST, "")


class PrBodyAttestationTest(unittest.TestCase):
    def test_verified_attestation_is_stated(self):
        body = sync.pr_body("v1.0.0", "v1.1.0", "", "abc", "built by release-engine.yml in acme/x at refs/tags/v1.1.0")
        self.assertIn("The build attestation matched: built by release-engine.yml", body)
        self.assertNotIn("Not attested", body)

    def test_accepted_missing_attestation_is_flagged(self):
        body = sync.pr_body("v1.0.0", "v1.1.0", "", "abc", "")
        self.assertIn("**Read before merging**", body)
        self.assertIn("Not attested", body)

    def test_main_reads_allow_unattested_from_the_environment(self):
        calls = []
        env = {"UPSTREAM": UPSTREAM, "MIRROR": "me/factory-engine", "GH_TOKEN": "t"}
        for value, expected in (("true", True), ("false", False), ("", False), ("TRUE", True)):
            with mock.patch.dict(os.environ, dict(env, ALLOW_UNATTESTED=value), clear=False), \
                    mock.patch.object(sync, "sync", lambda *a: calls.append(a) or None):
                sync.main()
            self.assertEqual(calls[-1][4], expected, value)


class SyncFlowTest(unittest.TestCase):
    """sync() with every network and git call faked: an unverifiable release stops before the mirror is touched."""

    def run_sync(self, fetch, allow=False):
        release = {"tag_name": TAG, "body": "", "assets": []}

        def download(rel, name, dest, token):
            Path(dest).write_bytes(b"engine bytes" if name == sync.TARBALL else f"{DIGEST}  {sync.TARBALL}\n".encode())

        git_calls = []
        with mock.patch.object(sync, "mirror_version", lambda *a: "v1.0.0"), \
                mock.patch.object(sync, "api_json", lambda path, token, **kw: release if path.endswith("/releases/latest") else []), \
                mock.patch.object(sync, "download_asset", download), \
                mock.patch.object(sync, "fetch_attestations", fetch), \
                mock.patch.object(sync, "safe_extract", lambda *a: git_calls.append("extract")), \
                mock.patch.object(sync, "git", lambda *a, **kw: git_calls.append("git")):
            try:
                sync.sync(UPSTREAM, "me/factory-engine", "t", "", allow)
            except sync.SyncError as e:
                return str(e), git_calls
            except Exception as e:  # later steps use the faked git; only the order matters here
                return f"later: {type(e).__name__}", git_calls
        return "", git_calls

    def test_a_missing_attestation_stops_before_extract_and_git(self):
        def none(*a):
            raise sync.Unattested("no attestation")
        message, calls = self.run_sync(none)
        self.assertIn("cannot verify the build attestation", message)
        self.assertEqual(calls, [])

    def test_a_wrong_attestation_stops_even_with_allow_unattested(self):
        message, calls = self.run_sync(lambda *a: [attestation(repository="https://github.com/evil/x")], allow=True)
        self.assertIn("no build attestation matches", message)
        self.assertEqual(calls, [])

    def test_a_matching_attestation_goes_on(self):
        message, calls = self.run_sync(lambda *a: [attestation()])
        self.assertTrue(message.startswith("later") or message == "", message)
        self.assertIn("extract", calls)


class TemplateWorkflowTokenTests(unittest.TestCase):
    """ADR-038, ADR-040: the template workflow writes workflow files in the mirror, so it needs a client identity: the client's own
    App token (the only place that asks for workflows: write) or the client token, picked by the identity action."""

    @classmethod
    def setUpClass(cls):
        import yaml
        path = ENGINE.parent / "template" / ".github" / "workflows" / "sync-engine.yml"
        cls.text = path.read_text(encoding="utf-8")
        cls.job = yaml.safe_load(cls.text)["jobs"]["sync"]
        cls.steps = {s.get("id"): s for s in cls.job["steps"] if s.get("id")}

    def test_the_app_token_is_scoped_to_the_mirror_with_three_permissions(self):
        with_ = self.steps["app"]["with"]
        self.assertTrue(self.steps["app"]["uses"].startswith("actions/create-github-app-token@"))
        self.assertEqual(with_["repositories"], "factory-engine")
        asked = {k: v for k, v in with_.items() if k.startswith("permission-")}
        self.assertEqual(asked, {"permission-contents": "write", "permission-pull-requests": "write", "permission-workflows": "write"})

    def test_the_job_itself_has_no_token_permissions(self):
        self.assertEqual(self.job["permissions"], {})

    def test_the_app_token_is_made_only_in_client_app_mode(self):
        self.assertIn("env.HAS_APP == 'true'", self.steps["app"]["if"])
        self.assertIn("vars.FACTORY_IDENTITY == 'client-app'", self.job["env"]["HAS_APP"])

    def test_the_token_comes_from_the_identity_action_with_the_needs_of_a_workflow_write_in_another_repo(self):
        ident = self.steps["identity"]
        self.assertTrue(ident["uses"].endswith("/actions/identity@v1"))
        self.assertEqual(ident["with"]["needs"], "cross-repo,workflow-files")
        self.assertEqual(ident["with"]["mode"], "${{ vars.FACTORY_IDENTITY }}")
        self.assertEqual(ident["with"]["client-token"], "${{ secrets.FACTORY_CLIENT_TOKEN }}")
        sync_step = [s for s in self.job["steps"] if str(s.get("uses", "")).endswith("/sync-engine@v1")][0]
        self.assertEqual(sync_step["with"]["token"], "${{ steps.identity.outputs.token }}")

    def test_the_old_fallback_secret_is_gone(self):
        self.assertNotIn("ENGINE_SYNC_TOKEN", self.text)

    def test_the_weekly_run_skips_without_a_client_identity_but_a_run_by_hand_fails_clearly(self):
        script = self.steps["setup"]["run"]
        self.assertIn('[ "$EVENT" = "schedule" ]', script)
        self.assertIn("client-app", script)
        self.assertIn("client-token", script)
        self.assertEqual(self.steps["identity"]["if"], "steps.setup.outputs.ready == 'true'")
