"""Tests for the dashboard snapshot builder (CONTRACTS.md section 42, ADR-041)."""
import importlib.util
import json
import os
import unittest
from datetime import datetime, timezone

from jsonschema import Draft7Validator

ENGINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location("build_snapshot", os.path.join(ENGINE, "actions", "snapshot", "build_snapshot.py"))
snap = importlib.util.module_from_spec(spec)
spec.loader.exec_module(snap)
with open(os.path.join(ENGINE, "schemas", "snapshot.schema.json"), encoding="utf-8") as _f:
    SCHEMA = json.load(_f)

NOW = datetime(2026, 12, 10, 9, 30, 0, tzinfo=timezone.utc)
REPO = "acme/factory"
BOT = "github-actions[bot]"


def meta(**kw):
    return f"{snap.STATUS_MARKER}\n| Stage | building |\n| Updated | 2026-12-10T09:00:00Z |\n\nSomething for a person to read.\n{snap.META_PREFIX}{json.dumps(kw)}{snap.META_SUFFIX}"


class FakeApi:
    def __init__(self, routes=None, files=None, dirs=None):
        self.routes, self.files, self.dirs = routes or {}, files or {}, dirs or {}
        self.requested = []

    def get(self, path):
        self.requested.append(path)
        return self.routes.get(path)

    def get_all(self, path, max_pages=3):
        self.requested.append(path)
        return self.routes.get(path, [])

    def read_file(self, repo, path, ref):
        self.requested.append(f"file:{path}@{ref}")
        return self.files.get((path, ref))

    def list_dir(self, repo, path, ref):
        return self.dirs.get((path, ref), [])


def issue(n, labels, state="open", title="T", pr=False):
    d = {"number": n, "title": title, "html_url": f"https://github.com/{REPO}/issues/{n}", "state": state, "updated_at": "2026-12-10T08:00:00Z",
         "user": {"login": "pat"}, "labels": [{"name": x} for x in labels]}
    if pr:
        d["pull_request"] = {"url": "https://api.github.com/x"}
    return d


def pr_json(n, draft=False, state="open", ref="factory/12-add"):
    return {"number": n, "title": f"PR {n}", "html_url": f"https://github.com/{REPO}/pull/{n}", "state": state, "draft": draft,
            "head": {"sha": "abc123", "ref": ref, "repo": {"full_name": REPO}}}


def make_api():
    comments12 = [
        {"user": {"login": "mallory"}, "body": meta(spec_pr=99) + "SECRET raw comment"},          # a person pasting the marker
        {"user": {"login": BOT}, "body": meta(spec_pr=5, prs=[7, "other/app#3", {"repo": "../bad", "number": 1}], spec_dir="specs/0012-add", proof={"checks_passed": 3, "checks_total": 4})},
    ]
    routes = {
        f"/repos/{REPO}": {"default_branch": "main"},
        f"/repos/{REPO}/issues?state=all&sort=updated&direction=desc&per_page=100": [
            issue(12, ["type:feature", "stage:code-review", "app:shop", "tier:2", "stage:needs-human"], title="Add CSV export"),
            issue(13, ["type:bug", "stage:released"], state="closed"),
            issue(14, ["question"]),                                                   # not a factory item
            issue(15, ["type:feature"], pr=True),                                      # a pull request
        ],
        f"/repos/{REPO}/issues/12/comments?per_page=100": comments12,
        f"/repos/{REPO}/pulls/5": pr_json(5, ref="spec/12-add"),
        f"/repos/{REPO}/pulls/7": pr_json(7, draft=True),
        f"/repos/{REPO}/commits/abc123/check-runs?per_page=100": {"check_runs": [
            {"name": "ci", "status": "completed", "conclusion": "success"},
            {"name": "factory/verify", "status": "completed", "conclusion": "failure", "completed_at": "2026-12-10T08:00:00Z", "html_url": "https://github.com/x", "output": {"title": "2 of 3 hidden tests failed"}}]},
        f"/repos/{REPO}/actions/runs?per_page=100": {"workflow_runs": [
            {"id": 1, "path": ".github/workflows/factory-build.yml@refs/heads/main", "status": "completed", "conclusion": "success", "display_title": "Build #12", "head_branch": "main", "event": "workflow_dispatch", "actor": {"login": "pat"}, "html_url": "https://github.com/r/1", "created_at": "2026-12-10T08:00:00Z"},
            {"id": 2, "path": ".github/workflows/factory-release.yml@refs/heads/main", "status": "waiting", "display_title": "Release shop", "html_url": "https://github.com/r/2", "created_at": "2026-12-10T09:00:00Z"},
            {"id": 3, "path": ".github/workflows/ci.yml", "status": "completed", "conclusion": "success"}]},
        f"/repos/{REPO}/actions/workflows/factory-setup.yml/runs?per_page=1": {"workflow_runs": [{"id": 9, "path": ".github/workflows/factory-setup.yml", "status": "completed", "conclusion": "failure", "event": "workflow_dispatch", "html_url": "https://github.com/r/9", "created_at": "2026-12-09T08:00:00Z"}]},
        f"/repos/{REPO}/pulls?state=open&per_page=100": [{"number": 40, "title": "Engine sync-engine v1.2.0", "html_url": "https://github.com/p/40", "head": {"ref": "chore/x"}}, {"number": 41, "title": "other", "head": {"ref": "x"}}],
        "/repos/acme/factory-engine/releases/latest": {"tag_name": "v1.3.0", "html_url": "https://github.com/rel", "published_at": "2026-12-01T00:00:00Z", "body": "notes"},
    }
    factory_yml = "version: 1\nengine: {ref: v1}\napps:\n  - name: shop\n    criticality: low\n    autonomy: {mode: open-prs}\n    repos: [{name: acme/shop}]\npolicies: {mode: shadow, limits: {max_files_changed: 40}}\nbudgets: {per_run_usd: 5}\nops:\n  runbooks:\n    - {name: restart-api, description: Restart, repo: acme/shop, workflow: ops.yml}\n"
    files = {
        ("factory.yml", "main"): factory_yml,
        ("VERSION", "main"): "v1.2.0\n",
        ("security/pentest-authorization.md", "main"): "---\nowner: Pat Owner\ntargets: [https://staging.example.com, https://api.staging.example.com]\nwindow: {start: 2026-12-01T00:00:00Z, end: 2026-12-24T00:00:00Z}\ntechniques: [recon]\nemergency_contact: sos-line@example.com\n---\nBody with SECRET text\n",
        ("findings/index.json", "factory-data"): json.dumps({"updated_at": "2026-12-10T00:00:00Z", "findings": {"fp1": {"tool": "trivy", "severity": "high", "title": "CVE-1", "repo": "acme/shop", "package": "x", "installed_version": "1", "fixed_version": "2", "status": "open", "issue": 12}, "fp2": "junk"}}),
        ("reports/2026-W49.json", "factory-data"): json.dumps({"week": "2026-W49", "metrics": {"hours_saved": {"value": 4, "numerator": 4, "denominator": 1}}, "new_field": {"a": 1}}),
        ("reports/2026-W48.json", "factory-data"): "{}",
        ("releases/shop/v1.0.0.json", "factory-data"): json.dumps({"version": "v1.0.0", "items": [{"number": 3}, 4], "approved_by": ["pat"], "created_at": "2026-12-01T00:00:00Z", "notes": "x" * 9000}),
        ("activity/2026-12.jsonl", "factory-data"): json.dumps({"ts": "2026-12-10T08:00:00Z", "issue": 12, "event": "stage-changed", "stage_from": "building", "stage_to": "code-review", "actor": BOT, "detail": "d", "token": "ghp_SECRET"}) + "\nnot json\n",
        ("receipts/12/100.json", "factory-data"): json.dumps({"pr": "acme/shop#7", "bundle": "dev", "controls": {"SOC2-CC8.1": {"evidence": "x"}}, "created_at": "2026-12-10T08:00:00Z", "run_url": "https://x"}),
    }
    dirs = {
        ("releases", "factory-data"): [{"name": "shop", "type": "dir"}],
        ("releases/shop", "factory-data"): [{"name": "v1.0.0.json", "type": "file"}, {"name": "README", "type": "file"}],
        ("reports", "factory-data"): [{"name": "2026-W48.json", "type": "file"}, {"name": "2026-W49.json", "type": "file"}],
        ("receipts", "factory-data"): [{"name": "12", "type": "dir"}],
        ("receipts/12", "factory-data"): [{"name": "100.json", "type": "file"}],
    }
    return FakeApi(routes, files, dirs)


def build(api=None, **over):
    cfg = {"repo": REPO, "bot_login": BOT, "stop": "", "schedule_minutes": 15, "config_path": "", "upstream": "acme/factory-engine", "identity": "github-token"}
    cfg.update(over)
    return snap.build(api or make_api(), cfg, now=NOW)


class SnapshotTests(unittest.TestCase):
    def test_matches_the_schema(self):
        errors = list(Draft7Validator(SCHEMA).iter_errors(build()))
        self.assertEqual([e.message for e in errors], [])

    def test_an_empty_factory_matches_the_schema(self):
        errors = list(Draft7Validator(SCHEMA).iter_errors(build(FakeApi({f"/repos/{REPO}": {"default_branch": "main"}}))))
        self.assertEqual([e.message for e in errors], [])

    def test_items_labels_and_stage(self):
        s = build()
        self.assertEqual([i["number"] for i in s["items"]], [12, 13], "questions and pull requests are not work items")
        i = s["items"][0]
        self.assertEqual((i["type"], i["stage"], i["app"], i["tier"], i["needs_human"]), ("feature", "code-review", "shop", 2, True))
        self.assertEqual(i["proof"], {"text": "proof 3/4", "kind": "bad"})

    def test_only_the_factory_login_is_trusted_for_status(self):
        i = build()["items"][0]
        self.assertNotIn(99, [r["number"] for r in i["prs"]], "a person who pastes the marker is ignored")
        self.assertEqual([(r["repo"], r["number"], r["role"]) for r in i["prs"]], [(REPO, 5, "spec"), (REPO, 7, "code"), ("other/app", 3, "code")])

    def test_needs_human_message_is_the_factory_text_not_a_comment(self):
        i = build()["items"][0]
        self.assertEqual(i["message"], "Something for a person to read.")
        self.assertEqual(build()["items"][1]["message"], "")

    def test_pull_requests_carry_check_status_and_unreadable_ones_say_so(self):
        pulls = {(p["repo"], p["number"]): p for p in build()["pulls"]}
        self.assertEqual(pulls[(REPO, 7)]["state"], "draft")
        self.assertEqual(pulls[(REPO, 7)]["checks"], "failing")
        self.assertEqual(pulls[(REPO, 7)]["verify"]["label"], "failure")
        self.assertIn("error", pulls[("other/app", 3)])

    def test_spec_link_follows_the_open_spec_branch(self):
        spec_info = build()["items"][0]["spec"]
        self.assertEqual(spec_info["url"], f"https://github.com/{REPO}/blob/spec/12-add/specs/0012-add/spec.md")
        self.assertEqual(spec_info["edit_url"], f"https://github.com/{REPO}/edit/spec/12-add/specs/0012-add/spec.md")

    def test_stop_state(self):
        self.assertEqual(build()["stop"], {"stopped": False, "value": ""})
        self.assertEqual(build(stop="incident 7")["stop"], {"stopped": True, "value": "incident 7"})

    def test_runs_waiting_and_setup(self):
        s = build()
        self.assertEqual([r["workflow"] for r in s["runs"]], ["factory-build", "factory-release"])
        self.assertEqual([r["id"] for r in s["waiting_runs"]], [2])
        self.assertEqual(s["setup"]["outcome"], "failure")

    def test_findings_report_releases_receipts_activity(self):
        s = build()
        self.assertEqual(s["security"]["findings"], [], "titles are not published by default")
        self.assertEqual(s["security"]["counts"], {"critical": 0, "high": 1, "medium": 0, "low": 0})
        self.assertFalse(s["security"]["titles_shown"])
        self.assertEqual(s["report"]["name"], "2026-W49.json")
        self.assertNotIn("new_field", s["report"]["data"], "fields the dashboard does not use are dropped")
        rel = s["releases"][0]["releases"][0]
        self.assertEqual((rel["version"], rel["items"], rel["approved_by"], len(rel["notes"])), ("v1.0.0", [3, 4], "pat", 4000))
        api = make_api()
        api.routes["/repos/acme/factory-engine/releases/latest"]["body"] = "n" * 3000
        self.assertEqual(len(build(api)["engine"]["upstream"]["notes"]), 500, "release notes are clipped to 500 characters")
        self.assertEqual(s["receipts"]["recent"][0]["controls"], ["SOC2-CC8.1"])
        self.assertEqual(len(s["activity"]), 1)
        self.assertNotIn("token", s["activity"][0])

    def test_finding_titles_only_with_the_setting(self):
        api = make_api()
        api.files[("factory.yml", "main")] += "dashboard: {show_finding_titles: true}\n"
        s = build(api)
        self.assertTrue(s["security"]["titles_shown"])
        self.assertEqual([f["title"] for f in s["security"]["findings"]], ["CVE-1"])
        self.assertEqual(list(Draft7Validator(SCHEMA).iter_errors(s)), [])
        self.assertNotIn("CVE-1", json.dumps(build()))

    def test_settings_are_a_parsed_allow_list_not_the_file(self):
        api = make_api()
        api.files[("factory.yml", "main")] += "company_rules: [SECRETRULE internal host db.corp.example]\n"
        s = build(api)
        self.assertNotIn("text", s["settings"])
        self.assertNotIn("SECRETRULE", json.dumps(s))
        self.assertNotIn("db.corp.example", json.dumps(s))
        self.assertEqual(sorted(s["settings"]), ["apps", "budgets", "engine_ref", "found", "identity", "limits", "mode", "path", "show_finding_titles"])

    def test_settings_runbooks_engine(self):
        s = build()
        self.assertEqual(s["settings"]["apps"], [{"name": "shop", "criticality": "low", "autonomy": "open-prs", "repos": ["acme/shop"]}])
        self.assertEqual((s["settings"]["mode"], s["settings"]["limits"], s["settings"]["identity"]), ("shadow", {"max_files_changed": 40}, "github-token"))
        self.assertEqual(s["runbooks"], [{"name": "restart-api", "description": "Restart"}])
        self.assertEqual(s["engine"]["version"], "v1.2.0")
        self.assertEqual(s["engine"]["upstream"]["tag"], "v1.3.0")
        self.assertEqual([p["number"] for p in s["engine"]["sync_prs"]], [40])

    def test_pentest_authorization_is_only_a_summary(self):
        s = build()
        self.assertEqual(s["pentest"]["authorization"], {"authorized": True, "window_end": "2026-12-24T00:00:00Z", "targets": 2})
        text = json.dumps(s)
        for needle in ("Pat Owner", "sos-line", "staging.example.com", "recon", "SECRET"):
            self.assertNotIn(needle, text)
        self.assertEqual(snap.front_matter("no front matter"), "")
        self.assertEqual(snap.front_matter("---\nnever closed"), "")

    def test_authorization_summary_cases(self):
        f = snap.authorization_summary
        self.assertEqual(f("---\nowner: x\ntargets: [https://a.example.com]\nwindow: {start: 2000-01-01T00:00:00Z, end: 2000-01-02T00:00:00Z}\n---\n", NOW),
                         {"authorized": False, "window_end": "2000-01-02T00:00:00Z", "targets": 1})
        self.assertEqual(f("---\ntargets: []\nwindow: {start: 2026-12-01, end: 2026-12-31}\n---\n", NOW)["authorized"], False)
        self.assertEqual(f("---\ntargets: [a]\nwindow: {start: 2026-12-01, end: 2026-12-31}\n---\n", NOW)["authorized"], True)
        for bad in ("", "garbage", "---\n: : [\n---\n", "---\n- a\n---\n"):
            self.assertEqual(f(bad, NOW), {"authorized": False, "window_end": None, "targets": 0})

    def test_security_item_titles_follow_the_setting(self):
        def with_vuln(show):
            api = make_api()
            key = f"/repos/{REPO}/issues?state=all&sort=updated&direction=desc&per_page=100"
            api.routes[key] = api.routes[key] + [{"number": 30, "title": "SQLi in /login", "state": "open", "labels": [{"name": "type:vuln"}, {"name": "stage:needs-human"}, {"name": "stage:triage"}], "html_url": "u", "user": {"login": "x"}},
                                                 {"number": 31, "title": "XSS poc", "state": "open", "labels": [{"name": "type:pentest"}, {"name": "stage:triage"}], "html_url": "u", "user": {"login": "x"}}]
            if show:
                api.files[("factory.yml", "main")] += "dashboard: {show_finding_titles: true}\n"
            return {i["number"]: i["title"] for i in build(api)["items"]}
        hidden = with_vuln(False)
        self.assertEqual((hidden[30], hidden[31], hidden[12]), ("", "", "Add CSV export"))
        shown = with_vuln(True)
        self.assertEqual((shown[30], shown[31]), ("SQLi in /login", "XSS poc"))

    def test_report_keeps_only_dashboard_fields(self):
        api = make_api()
        api.files[("reports/2026-W49.json", "factory-data")] = json.dumps({"week": "2026-W49", "generated_at": "2026-12-07T00:00:00Z", "secret_top": "TOPSECRET", "repos": ["acme/private"],
            "metrics": {"hours_saved": {"value": 4, "numerator": 4, "denominator": 1, "note": "n", "raw": {"issues": ["TITLE"]}}, "bad": "x"}})
        data = build(api)["report"]["data"]
        self.assertEqual(data, {"week": "2026-W49", "generated_at": "2026-12-07T00:00:00Z", "metrics": {"hours_saved": {"value": 4, "numerator": 4, "denominator": 1, "note": "n"}}})
        self.assertEqual(snap.pick_report("junk"), {})
        self.assertEqual(snap.pick_report({"metrics": [{"name": "a", "value": 1, "x": 2}]}), {"metrics": {"a": {"value": 1}}})

    def test_no_secret_or_raw_comment_text_reaches_the_file(self):
        text = json.dumps(build())
        for needle in ("SECRET", "ghp_", "mallory", "Bearer"):
            self.assertNotIn(needle, text)

    def test_no_body_text_of_issues_is_copied(self):
        api = make_api()
        api.routes[f"/repos/{REPO}/issues?state=all&sort=updated&direction=desc&per_page=100"][0]["body"] = "PRIVATE ISSUE BODY"
        self.assertNotIn("PRIVATE ISSUE BODY", json.dumps(build(api)))

    def test_checks_summary(self):
        S = snap.summarize_checks
        self.assertEqual(S(None), "unknown")
        self.assertEqual(S([]), "none")
        self.assertEqual(S([{"status": "completed", "conclusion": "success"}, {"status": "in_progress"}]), "pending")
        self.assertEqual(S([{"status": "completed", "conclusion": "timed_out"}]), "failing")
        self.assertEqual(S([{"status": "completed", "conclusion": "skipped"}]), "passing")

    def test_pr_refs_drop_bad_entries(self):
        refs = snap.pr_refs({"spec_pr": "5", "prs": [True, 0, "x", "a/b#2", 2, 2], "code_pr": {"repo": "a/b", "number": 9}}, REPO)
        self.assertEqual([(r["repo"], r["number"]) for r in refs], [(REPO, 5), ("a/b", 2), (REPO, 2), ("a/b", 9)])

    def test_main_needs_a_token_and_writes_the_file(self):
        import io, contextlib, tempfile
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            self.assertEqual(snap.main(["--out", "x.json"], env={}), 2)
        self.assertIn("GITHUB_TOKEN", err.getvalue())
        out = os.path.join(tempfile.mkdtemp(), "data", "snapshot.json")
        original = snap.Api
        snap.Api = lambda *a, **k: make_api()
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                code = snap.main(["--out", out], env={"GITHUB_TOKEN": "t", "GITHUB_REPOSITORY": REPO})
        finally:
            snap.Api = original
        self.assertEqual(code, 0)
        with open(out, encoding="utf-8") as f:
            self.assertEqual(json.load(f)["version"], 1)


if __name__ == "__main__":
    unittest.main()
