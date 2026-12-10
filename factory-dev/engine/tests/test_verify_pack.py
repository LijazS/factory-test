"""Tests for the offline evidence pack verifier (CONTRACTS.md section 31)."""
import hashlib
import importlib.util
import io
import json
import os
import tempfile
import unittest
import zipfile
from contextlib import redirect_stdout
from datetime import datetime, timezone
from unittest import mock

ENGINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, os.path.join(ENGINE, *rel))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ev = load("build_evidence", ["actions", "evidence", "build_evidence.py"])
vp = load("verify_pack", ["actions", "evidence", "verify_pack.py"])
FIXTURE = os.path.join(ENGINE, "tests", "fixtures", "chain.jsonl")
NOW = datetime(2027, 1, 5, 8, 0, 0, tzinfo=timezone.utc)

RECEIPT = {
    "issue": 12, "pr": 9, "parent_sha": "p", "head_sha": "h", "run_url": "https://github.com/acme/f/actions/runs/2", "created_at": "2026-12-07T10:05:00Z",
    "checks": [{"name": "tests", "passed": True}],
    "controls": [
        {"id": "SOC2-CC8.1", "framework": "SOC 2 Trust Services Criteria", "ref": "CC8.1", "title": "Change management", "why": "w", "evidence": ["pr", "head_sha"]},
        {"id": "ISO27001-A.8.29", "framework": "ISO/IEC 27001:2022 Annex A", "ref": "A 8.29", "title": "Security testing", "why": "w", "evidence": ["checks"]},
    ],
}


def write(root, rel, text):
    path = os.path.join(root, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


def rewrite(zip_path, changes, fix_manifest=False):
    """Copy the zip with {name: bytes or None (delete)} applied; fix_manifest recomputes the sha256 of changed files."""
    with zipfile.ZipFile(zip_path) as zf:
        members = {n: zf.read(n) for n in zf.namelist()}
    members.update({k: v for k, v in changes.items() if v is not None})
    for k, v in changes.items():
        if v is None:
            members.pop(k)
    if fix_manifest:
        manifest = json.loads(members["manifest.json"])
        for entry in manifest["files"]:
            if entry["path"] in members:
                entry["sha256"] = hashlib.sha256(members[entry["path"]]).hexdigest()
                entry["bytes"] = len(members[entry["path"]])
        members["manifest.json"] = json.dumps(manifest).encode()
    out = zip_path + ".new"
    with zipfile.ZipFile(out, "w") as zf:
        for name, data in members.items():
            zf.writestr(name, data)
    return out


class VerifyPackTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        data = os.path.join(self.tmp.name, "data")
        out = os.path.join(self.tmp.name, "out")
        with open(FIXTURE, encoding="utf-8") as handle:
            write(data, "activity/2026-12.jsonl", handle.read())
        write(data, "receipts/12/2.json", json.dumps(RECEIPT))
        env = {"FROM": "2026-12-01", "TO": "2026-12-31", "DATA_DIR": data, "OUT_DIR": out, "GITHUB_REPOSITORY": "acme/f"}
        name, _ = ev.run(env, now=NOW)
        self.zip = os.path.join(out, name)

    def tearDown(self):
        self.tmp.cleanup()

    def problems(self, path=None):
        problems, notes, stats = vp.verify(path or self.zip)
        return problems

    def test_fixture_chain_agrees_with_the_javascript_implementation(self):
        # tests/fixtures/chain.jsonl was written by record_activity.js; record_activity.test.js recomputes it in JS.
        prev = vp.GENESIS
        with open(FIXTURE, encoding="utf-8") as handle:
            lines = [json.loads(l) for l in handle.read().splitlines()]
        self.assertGreaterEqual(len(lines), 6)   # includes keys "9"/"10" and astral-plane keys written by the JS side
        for line in lines:
            body = {k: v for k, v in line.items() if k != "hash"}
            self.assertEqual(line["prev"], prev)
            self.assertEqual(vp.chain_hash(body), line["hash"])
            prev = line["hash"]

    def test_a_good_pack_verifies(self):
        problems, notes, stats = vp.verify(self.zip)
        self.assertEqual(problems, [])
        self.assertEqual(stats["chained_lines"], 6)  # the export re-writes the lines (escaped unicode); the hashes still match
        self.assertEqual(stats["controls"], 2)
        buffer = io.StringIO()
        with redirect_stdout(buffer):
            self.assertEqual(vp.main([self.zip]), 0)
        self.assertIn("OK", buffer.getvalue())

    def test_a_changed_file_fails_the_sha256_check(self):
        bad = rewrite(self.zip, {"receipts/12/2.json": b"{}"})
        self.assertIn("sha256 differs: receipts/12/2.json", self.problems(bad))

    def test_extra_and_missing_files_are_reported(self):
        self.assertIn("zip: extra.txt is not listed in manifest.json", self.problems(rewrite(self.zip, {"extra.txt": b"x"})))
        self.assertIn("manifest: AUDITOR.md is listed but not in the zip", self.problems(rewrite(self.zip, {"AUDITOR.md": None})))

    def test_an_edited_activity_line_breaks_the_chain_even_with_a_fixed_manifest(self):
        with zipfile.ZipFile(self.zip) as zf:
            text = zf.read("activity/2026-12.jsonl").decode()
        bad = rewrite(self.zip, {"activity/2026-12.jsonl": text.replace('"actor":"alice"', '"actor":"mallory"').encode()}, fix_manifest=True)
        problems = self.problems(bad)
        self.assertTrue(any("line 1: hash does not match" in p for p in problems), problems)

    def test_a_removed_middle_line_breaks_the_chain(self):
        with zipfile.ZipFile(self.zip) as zf:
            lines = zf.read("activity/2026-12.jsonl").decode().splitlines()
        bad = rewrite(self.zip, {"activity/2026-12.jsonl": ("\n".join([lines[0], lines[2]]) + "\n").encode()}, fix_manifest=True)
        self.assertTrue(any("line 2: prev is not the hash" in p for p in self.problems(bad)))

    def test_lines_from_before_the_chain_are_counted_not_failed(self):
        data = os.path.join(self.tmp.name, "data2")
        write(data, "activity/2026-12.jsonl", '{"ts":"2026-12-02T00:00:00Z","issue":1,"event":"old"}\n')
        env = {"FROM": "2026-12-01", "TO": "2026-12-31", "DATA_DIR": data, "OUT_DIR": os.path.join(self.tmp.name, "out2")}
        name, _ = ev.run(env, now=NOW)
        problems, notes, _ = vp.verify(os.path.join(self.tmp.name, "out2", name))
        self.assertEqual(problems, [])
        self.assertTrue(any("without a hash" in n for n in notes))

    def test_a_pack_that_starts_mid_chain_notes_the_anchor(self):
        with zipfile.ZipFile(self.zip) as zf:
            lines = zf.read("activity/2026-12.jsonl").decode().splitlines()
        part = rewrite(self.zip, {"activity/2026-12.jsonl": ("\n".join(lines[1:]) + "\n").encode()}, fix_manifest=True)
        problems, notes, _ = vp.verify(part)
        self.assertEqual(problems, [])
        self.assertTrue(any("anchor prev" in n for n in notes))

    def pack_with_months(self, nov_lines, dec_lines, extra_manifest=None):
        data = os.path.join(self.tmp.name, "dm")
        write(data, "activity/2026-11.jsonl", "".join(json.dumps(l) + "\n" for l in nov_lines))
        write(data, "activity/2026-12.jsonl", "".join(json.dumps(l) + "\n" for l in dec_lines))
        out = os.path.join(self.tmp.name, "outm")
        name, manifest = ev.run({"FROM": "2026-11-01", "TO": "2026-12-31", "DATA_DIR": data, "OUT_DIR": out}, now=NOW)
        return os.path.join(out, name), manifest

    def chain(self, events, month, prev=None):
        out = []
        for n, event in enumerate(events):
            body = {"ts": f"{month}-0{n + 1}T10:00:00.000Z", "issue": 1, "event": event, "prev": prev or vp.GENESIS}
            body["hash"] = vp.chain_hash(body)
            prev = body["hash"]
            out.append(body)
        return out

    def test_canonical_json_orders_keys_by_code_point(self):
        self.assertEqual(vp.canonical_json({"10": 1, "9": 2, "\U0001F600": 3, "\uff5e": 4, "b": 5}),
                         '{"10":1,"9":2,"b":5,"\uff5e":4,"\U0001F600":3}')

    def test_non_integer_numbers_are_refused_and_reported(self):
        for bad in (1.5, 1.0, 1e21, 2 ** 60):
            with self.assertRaises(ValueError):
                vp.canonical_json({"detail": {"cost": bad}})
        self.assertEqual(vp.canonical_json({"a": True, "b": None, "c": -3}), '{"a":true,"b":null,"c":-3}')
        with zipfile.ZipFile(self.zip) as zf:
            first = zf.read("activity/2026-12.jsonl").decode().split("\n")[0]
        bad_line = first.replace('"actor":"alice"', '"actor":"alice","cost":1.5')
        self.assertNotEqual(bad_line, first)
        with zipfile.ZipFile(self.zip) as zf:
            lines = zf.read("activity/2026-12.jsonl").decode().split("\n")
        lines[0] = bad_line
        bad = rewrite(self.zip, {"activity/2026-12.jsonl": "\n".join(lines).encode()}, fix_manifest=True)
        problems = self.problems(bad)
        self.assertTrue(any("line 1:" in p and "only allows integers" in p for p in problems), problems)

    def test_months_chain_into_each_other(self):
        nov = self.chain(["a", "b"], "2026-11")
        dec = self.chain(["c"], "2026-12", prev=nov[-1]["hash"])
        path, _ = self.pack_with_months(nov, dec)
        self.assertEqual(self.problems(path), [])

    def test_a_month_that_does_not_continue_the_month_before_is_a_problem(self):
        nov = self.chain(["a", "b"], "2026-11")
        dec = self.chain(["c"], "2026-12", prev="f" * 64)
        path, _ = self.pack_with_months(nov, dec)
        self.assertTrue(any("chain is broken between the months" in p for p in self.problems(path)), self.problems(path))

    def test_a_file_restarting_at_genesis_mid_range_is_a_problem(self):
        nov = self.chain(["a", "b"], "2026-11")
        dec = self.chain(["c"], "2026-12")            # starts at genesis although November is in the pack
        path, _ = self.pack_with_months(nov, dec)
        self.assertTrue(any("genesis" in p for p in self.problems(path)), self.problems(path))
        gap = self.chain(["c"], "2026-12")
        data = os.path.join(self.tmp.name, "dg")
        write(data, "activity/2026-09.jsonl", "".join(json.dumps(l) + "\n" for l in self.chain(["a"], "2026-09")))
        write(data, "activity/2026-12.jsonl", "".join(json.dumps(l) + "\n" for l in gap))
        name, _ = ev.run({"FROM": "2026-09-01", "TO": "2026-12-31", "DATA_DIR": data, "OUT_DIR": os.path.join(self.tmp.name, "outg")}, now=NOW)
        self.assertTrue(any("genesis" in p for p in self.problems(os.path.join(self.tmp.name, "outg", name))))

    def test_the_manifest_pins_the_head_of_the_chain(self):
        nov = self.chain(["a"], "2026-11")
        dec = self.chain(["c", "d"], "2026-12", prev=nov[-1]["hash"])
        path, manifest = self.pack_with_months(nov, dec)
        self.assertEqual(manifest["activity_head"], {"file": "activity/2026-12.jsonl", "hash": dec[-1]["hash"]})
        with zipfile.ZipFile(path) as zf:
            tampered = json.loads(zf.read("manifest.json"))
        tampered["activity_head"]["hash"] = "0" * 64
        bad = rewrite(path, {"manifest.json": json.dumps(tampered).encode()})
        self.assertTrue(any("activity_head" in p for p in self.problems(bad)), self.problems(bad))

    def test_control_entries_must_point_at_files_lines_and_filled_fields(self):
        with zipfile.ZipFile(self.zip) as zf:
            index = json.loads(zf.read("controls/index.json"))
        cc = index["controls"][1]
        self.assertEqual(cc["id"], "SOC2-CC8.1")
        cc["receipts"][0]["path"] = "receipts/99/1.json"
        cc["activity"].append({"file": "activity/2026-12.jsonl", "line": 99})
        cc["file"] = "controls/missing.md"
        bad = rewrite(self.zip, {"controls/index.json": json.dumps(index).encode()}, fix_manifest=True)
        problems = self.problems(bad)
        self.assertTrue(any("receipt receipts/99/1.json is not in the pack" in p for p in problems), problems)
        self.assertTrue(any("has no line 99" in p for p in problems))
        self.assertTrue(any("controls/missing.md is not in the pack" in p for p in problems))
        # the receipt now claims a control the index no longer lists it under
        self.assertTrue(any("claims SOC2-CC8.1 but controls/index.json does not list it" in p for p in problems))

    def test_a_claim_with_an_empty_evidence_field_fails(self):
        receipt = dict(RECEIPT, head_sha="")
        bad = rewrite(self.zip, {"receipts/12/2.json": json.dumps(receipt).encode()}, fix_manifest=True)
        self.assertTrue(any("field head_sha is empty" in p for p in self.problems(bad)))

    def test_not_a_zip_and_no_manifest(self):
        path = os.path.join(self.tmp.name, "x.zip")
        with open(path, "w") as handle:
            handle.write("nope")
        self.assertTrue(self.problems(path)[0].startswith("cannot open"))
        self.assertIn("manifest.json is missing or not JSON", self.problems(rewrite(self.zip, {"manifest.json": None})))

    def test_attestation_is_skipped_without_gh_and_never_faked(self):
        with mock.patch.object(vp.shutil, "which", return_value=None):
            status, text = vp.check_attestation(self.zip, "bundle.json", "acme/f")
        self.assertEqual(status, "skipped")
        self.assertIn("not checked", text)
        with mock.patch.object(vp.shutil, "which", return_value="/usr/bin/gh"):
            self.assertEqual(vp.check_attestation(self.zip, "bundle.json", "")[0], "skipped")  # no repo to match
        buffer = io.StringIO()
        with mock.patch.object(vp.shutil, "which", return_value=None), redirect_stdout(buffer):
            self.assertEqual(vp.main([self.zip, "--attestation", "bundle.json"]), 0)
        self.assertIn("SKIPPED", buffer.getvalue())

    def test_failing_pack_exits_non_zero(self):
        bad = rewrite(self.zip, {"receipts/12/2.json": b"{}"})
        buffer = io.StringIO()
        with redirect_stdout(buffer):
            self.assertEqual(vp.main([bad]), 1)
        self.assertIn("FAIL", buffer.getvalue())


if __name__ == "__main__":
    unittest.main()
