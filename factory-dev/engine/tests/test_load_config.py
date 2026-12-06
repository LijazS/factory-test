import copy
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
ROOT = ENGINE.parents[1]
sys.path.insert(0, str(ENGINE / "actions" / "load-config"))

import load_config  # noqa: E402

SCHEMA_PATH = ENGINE / "schemas" / "factory.schema.json"
TEMPLATE = ROOT / "factory-dev" / "template" / "factory.yml"
EXAMPLE = ROOT / "software-factory" / "examples" / "factory.yml"


class LoadConfigTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = json.loads(SCHEMA_PATH.read_text())

    def template(self):
        return copy.deepcopy(load_config.load(TEMPLATE))

    def errors_for(self, cfg):
        return load_config.validate(cfg, self.schema)

    def test_valid_configs_pass(self):
        for path in (TEMPLATE, EXAMPLE):
            with self.subTest(path=path.name):
                self.assertEqual(self.errors_for(load_config.load(path)), [])

    def test_summarize_template(self):
        out = load_config.summarize(load_config.load(TEMPLATE))
        self.assertEqual(out["engine_ref"], "v1")
        self.assertEqual(out["policy_mode"], "shadow")
        self.assertEqual(out["apps_csv"], "juice-shop")
        self.assertEqual(out["repos_csv"], "OWNER/juice-shop")
        self.assertEqual(json.loads(out["config_json"]), load_config.load(TEMPLATE))

    def test_summarize_example(self):
        cfg = load_config.load(EXAMPLE)
        out = load_config.summarize(cfg)
        self.assertEqual(out["apps_csv"].split(","), [a["name"] for a in cfg["apps"]])
        repos = out["repos_csv"].split(",")
        self.assertEqual(len(repos), len(set(repos)))
        self.assertEqual(repos[0], cfg["apps"][0]["repos"][0]["name"])

    def test_policy_mode_defaults_to_shadow(self):
        cfg = self.template()
        del cfg["policies"]
        self.assertEqual(load_config.summarize(cfg)["policy_mode"], "shadow")

    def test_repos_are_unique(self):
        cfg = self.template()
        cfg["apps"].append({"name": "other", "repos": [{"name": "OWNER/juice-shop"}, {"name": "OWNER/new"}]})
        self.assertEqual(load_config.summarize(cfg)["repos_csv"], "OWNER/juice-shop,OWNER/new")

    def test_missing_apps(self):
        cfg = self.template()
        del cfg["apps"]
        errors = self.errors_for(cfg)
        self.assertEqual(len(errors), 1)
        self.assertIn("apps", errors[0])

    def test_bad_repo_name(self):
        cfg = self.template()
        cfg["apps"][0]["repos"][0]["name"] = "not a repo"
        errors = self.errors_for(cfg)
        self.assertEqual(len(errors), 1)
        self.assertIn("apps.0.repos.0.name", errors[0])

    def test_bad_policy_mode(self):
        cfg = self.template()
        cfg["policies"]["mode"] = "yolo"
        errors = self.errors_for(cfg)
        self.assertEqual(len(errors), 1)
        self.assertIn("policies.mode", errors[0])
        self.assertIn("yolo", errors[0])

    def test_bad_secret_name(self):
        cfg = self.template()
        cfg["github_app"]["app_id_secret"] = "lower-case"
        errors = self.errors_for(cfg)
        self.assertEqual(len(errors), 1)
        self.assertIn("github_app.app_id_secret", errors[0])

    def test_main_writes_outputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_file = Path(tmp) / "output"
            env = {"CONFIG_PATH": str(TEMPLATE), "SCHEMA_PATH": str(SCHEMA_PATH), "GITHUB_OUTPUT": str(out_file)}
            old = {k: os.environ.get(k) for k in env}
            os.environ.update(env)
            try:
                self.assertEqual(load_config.main(), 0)
            finally:
                for k, v in old.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v
            text = out_file.read_text()
        self.assertIn("engine_ref=v1\n", text)
        self.assertIn("policy_mode=shadow\n", text)
        self.assertIn("apps_csv=juice-shop\n", text)
        self.assertIn("repos_csv=OWNER/juice-shop\n", text)
        # config_json uses the heredoc form and the body is the compact JSON
        lines = text.splitlines()
        start = next(i for i, l in enumerate(lines) if l.startswith("config_json<<"))
        delimiter = lines[start].split("<<", 1)[1]
        self.assertEqual(lines[start + 2], delimiter)
        self.assertEqual(json.loads(lines[start + 1]), load_config.load(TEMPLATE))

    def test_main_fails_on_invalid_config(self):
        cfg = self.template()
        del cfg["apps"]
        import yaml

        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "factory.yml"
            bad.write_text(yaml.safe_dump(cfg))
            out_file = Path(tmp) / "output"
            os.environ.update({"CONFIG_PATH": str(bad), "SCHEMA_PATH": str(SCHEMA_PATH), "GITHUB_OUTPUT": str(out_file)})
            try:
                self.assertEqual(load_config.main(), 1)
            finally:
                for k in ("CONFIG_PATH", "SCHEMA_PATH", "GITHUB_OUTPUT"):
                    os.environ.pop(k, None)
            self.assertFalse(out_file.exists())


if __name__ == "__main__":
    unittest.main()
