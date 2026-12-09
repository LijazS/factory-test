"""Tests for the evidence export script (CONTRACTS.md section 31)."""
import base64
import hashlib
import importlib.util
import json
import os
import tempfile
import unittest
import zipfile
from datetime import datetime, timezone

ENGINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join(ENGINE, "actions", "evidence", "build_evidence.py")
spec = importlib.util.spec_from_file_location("build_evidence", SCRIPT)
ev = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ev)

NOW = datetime(2027, 1, 5, 8, 0, 0, tzinfo=timezone.utc)


def write(root, rel, text):
    path = os.path.join(root, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as handle:
        handle.write(text)


def jline(**kw):
    return json.dumps(kw) + "\n"


class FakeApi:
    repo = "acme/factory"

    def __init__(self, fail=False):
        self.fail = fail
        self.calls = []

    def get(self, path, params=None):
        self.calls.append((path, params))
        if self.fail:
            raise RuntimeError("boom")
        if path == "/repos/acme/factory":
            return {"default_branch": "main"}
        if path == "/repos/acme/factory/commits":
            if "since" in params:
                return [{"sha": "c2", "commit": {"committer": {"date": "2026-12-10T10:00:00Z"}, "message": "Extend window\n\nbody"}}]
            return [{"sha": "c1", "commit": {"committer": {"date": "2026-11-01T10:00:00Z"}, "message": "First"}}]
        if path.endswith("/pulls"):
            n = 7 if "c2" in path else 3
            return [{"number": n, "title": f"PR {n}", "user": {"login": "author"}, "merged_at": "2026-12-10T09:00:00Z", "base": {"ref": "main"}, "head": {"sha": f"h{n}"}}]
        if "/contents/" in path:
            return {"content": base64.b64encode(f"file at {params['ref']}".encode()).decode()}
        raise AssertionError(path)

    def pages(self, path):
        n = path.split("/")[-2]
        sha = f"h{n}"
        return [{"user": {"login": "Reviewer"}, "state": "APPROVED", "commit_id": sha, "submitted_at": "2026-12-10T09:30:00Z"},
                {"user": {"login": "author"}, "state": "APPROVED", "commit_id": sha, "submitted_at": "2026-12-10T09:31:00Z"}]


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data = os.path.join(self.tmp.name, "data")
        self.out = os.path.join(self.tmp.name, "out")
        write(self.data, "activity/2026-12.jsonl", jline(ts="2026-11-30T23:59:59Z", event="old") + "garbage\n" + jline(ts="2026-12-01T00:00:00Z", event="in-first") + jline(ts="2026-12-31T23:59:59Z", event="in-last"))
        write(self.data, "activity/2027-01.jsonl", jline(ts="2027-01-01T00:00:00Z", event="after"))
        write(self.data, "receipts/5/100.json", json.dumps({"created_at": "2026-12-15T10:00:00Z"}))
        write(self.data, "receipts/5/50.json", json.dumps({"created_at": "2026-11-15T10:00:00Z"}))
        write(self.data, "releases/shop/v1.json", json.dumps({"created_at": "2026-12-20T10:00:00Z"}))
        write(self.data, "reports/2026-W50.json", json.dumps({"generated_at": "2026-12-07T05:41:00Z"}))
        write(self.data, "reports/2026-W40.json", json.dumps({"generated_at": "2026-10-05T05:41:00Z"}))
        write(self.data, "findings/index.json", '{"findings": {}}')
        write(self.data, "pentest/index.json", '{"findings": {}}')
        write(self.data, "other/secret.txt", "not evidence")
        self.env = {"FROM": "2026-12-01", "TO": "2026-12-31", "DATA_DIR": self.data, "OUT_DIR": self.out, "GITHUB_REPOSITORY": "acme/factory"}

    def tearDown(self):
        self.tmp.cleanup()

    def test_date_validation(self):
        for bad in ["", "2026-1-1", "2026-02-30", "tomorrow"]:
            with self.assertRaises(ev.UsageError):
                ev.parse_day(bad, "from")
        with self.assertRaises(ev.UsageError):
            ev.day_range("2026-12-05", "2026-12-01")
        start, end = ev.day_range("2026-12-01", "2026-12-01")
        self.assertEqual((end - start).days, 1)

    def test_picks_files_in_range_and_writes_manifest_with_sha256(self):
        name, manifest = ev.run(self.env, now=NOW)
        self.assertEqual(name, "evidence-2026-12-01-2026-12-31.zip")
        paths = [f["path"] for f in manifest["files"]]
        self.assertEqual(paths, ["AUDITOR.md", "activity/2026-12.jsonl", "controls/index.json", "findings/index.json", "pentest/index.json", "receipts/5/100.json", "releases/shop/v1.json", "reports/2026-W50.json"])
        with zipfile.ZipFile(os.path.join(self.out, name)) as zf:
            self.assertEqual(zf.namelist()[0], "manifest.json")
            lines = zf.read("activity/2026-12.jsonl").decode().splitlines()
            self.assertEqual([json.loads(l)["event"] for l in lines], ["in-first", "in-last"])
            self.assertNotIn("other/secret.txt", zf.namelist())
            for entry in manifest["files"]:
                data = zf.read(entry["path"])
                self.assertEqual(hashlib.sha256(data).hexdigest(), entry["sha256"])
                self.assertEqual(len(data), entry["bytes"])
            self.assertEqual(json.loads(zf.read("manifest.json")), manifest)
        with open(os.path.join(self.out, "manifest.json")) as handle:
            self.assertEqual(json.load(handle), manifest)
        self.assertEqual(manifest["from"], "2026-12-01")
        self.assertEqual(manifest["to"], "2026-12-31")
        self.assertTrue(any("No token" in w for w in manifest["warnings"]))

    def test_zip_is_reproducible(self):
        name, _ = ev.run(self.env, now=NOW)
        def read():
            with open(os.path.join(self.out, name), "rb") as handle:
                return handle.read()
        first = read()
        ev.run(self.env, now=NOW)
        self.assertEqual(first, read())

    def test_missing_data_branch_gives_an_empty_export_with_a_warning(self):
        env = dict(self.env, DATA_DIR=os.path.join(self.tmp.name, "nope"))
        _, manifest = ev.run(env, now=NOW)
        self.assertEqual([f["path"] for f in manifest["files"]], ["AUDITOR.md", "controls/index.json"])
        self.assertTrue(any("factory-data branch does not exist" in w for w in manifest["warnings"]))

    def receipt_with_controls(self):
        controls = [
            {"id": "SOC2-CC8.1", "framework": "SOC 2 Trust Services Criteria", "ref": "CC8.1", "title": "Change management", "why": "A PR.", "evidence": ["pr", "head_sha"]},
            {"id": "ISO27001-A.8.15", "framework": "ISO/IEC 27001:2022 Annex A", "ref": "A 8.15", "title": "Logging", "why": "Logged.", "evidence": ["issue", "run_url"]},
        ]
        receipt = {"issue": 12, "pr": 9, "head_sha": "abc", "run_url": "https://x/run/1", "created_at": "2026-12-15T10:00:00Z", "controls": controls}
        write(self.data, "receipts/12/1.json", json.dumps(receipt))
        write(self.data, "activity/2026-12.jsonl", jline(ts="2026-12-01T00:00:00Z", issue=1, run_url="", event="in-first")
              + jline(ts="2026-12-15T10:00:00Z", issue=12, run_url="https://x/run/1", event="pr-opened"))

    def test_controls_index_and_pages_list_receipts_and_activity_lines(self):
        self.receipt_with_controls()
        name, manifest = ev.run(self.env, now=NOW)
        with zipfile.ZipFile(os.path.join(self.out, name)) as zf:
            index = json.loads(zf.read("controls/index.json"))
            page = zf.read("controls/SOC2-CC8.1.md").decode()
            self.assertIn("controls/ISO27001-A.8.15.md", zf.namelist())
            auditor = zf.read("AUDITOR.md").decode()
        self.assertEqual([c["id"] for c in index["controls"]], ["ISO27001-A.8.15", "SOC2-CC8.1"])
        cc = index["controls"][1]
        self.assertEqual(cc["file"], "controls/SOC2-CC8.1.md")
        self.assertEqual([r["path"] for r in cc["receipts"]], ["receipts/12/1.json"])
        self.assertEqual(cc["receipts"][0]["values"], {"pr": 9, "head_sha": "abc"})
        self.assertEqual([(a["file"], a["line"], a["event"]) for a in cc["activity"]], [("activity/2026-12.jsonl", 2, "pr-opened")])
        self.assertIn("`pr` = `9`", page)
        self.assertIn("activity/2026-12.jsonl` line 2", page)
        self.assertIn("2026-12-01 to 2026-12-31", auditor)
        self.assertIn("2 control(s) with evidence", auditor)
        self.assertIn("verify_pack.py", auditor)
        self.assertIn("AUDITOR.md", [f["path"] for f in manifest["files"]])

    def test_receipts_without_controls_are_not_counted_for_any_control(self):
        _, manifest = ev.run(self.env, now=NOW)  # the receipt in setUp is from before controls
        with zipfile.ZipFile(os.path.join(self.out, "evidence-2026-12-01-2026-12-31.zip")) as zf:
            self.assertEqual(json.loads(zf.read("controls/index.json")), {"version": 1, "controls": []})

    def test_pack_with_controls_is_reproducible(self):
        self.receipt_with_controls()
        name, _ = ev.run(self.env, now=NOW)
        with open(os.path.join(self.out, name), "rb") as handle:
            first = handle.read()
        ev.run(self.env, now=NOW)
        with open(os.path.join(self.out, name), "rb") as handle:
            self.assertEqual(first, handle.read())

    def test_authorization_history_has_prs_and_approvers_without_the_author(self):
        env = dict(self.env, GITHUB_TOKEN="t")
        name, manifest = ev.run(env, now=NOW, api_factory=lambda token, repo: FakeApi())
        paths = [f["path"] for f in manifest["files"]]
        self.assertIn("authorization/c1.md", paths)
        self.assertIn("authorization/c2.md", paths)
        with zipfile.ZipFile(os.path.join(self.out, name)) as zf:
            history = json.loads(zf.read("authorization/history.json"))
            self.assertEqual(zf.read("authorization/c2.md"), b"file at c2")
        self.assertEqual([h["commit"] for h in history], ["c1", "c2"])
        self.assertEqual([h["in_range"] for h in history], [False, True])
        self.assertEqual(history[1]["pr"], 7)
        self.assertEqual(history[1]["approvers"], ["reviewer"])
        self.assertEqual(history[1]["message"], "Extend window")

    def test_api_failure_is_a_warning_and_the_rest_is_still_exported(self):
        env = dict(self.env, GITHUB_TOKEN="t")
        _, manifest = ev.run(env, now=NOW, api_factory=lambda token, repo: FakeApi(fail=True))
        self.assertTrue(any("could not be read" in w for w in manifest["warnings"]))
        self.assertIn("receipts/5/100.json", [f["path"] for f in manifest["files"]])
        self.assertNotIn("boom", json.dumps(manifest))  # the error text is not copied into the manifest


if __name__ == "__main__":
    unittest.main()
