"""factory.yml without a github_app block is valid (ADR-040: the block is only for client-app mode)."""
import json
import os
import unittest

import yaml
from jsonschema import Draft7Validator

ENGINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
with open(os.path.join(ENGINE, "schemas", "factory.schema.json"), encoding="utf-8") as _f:
    SCHEMA = json.load(_f)
APP = {"name": "shop", "criticality": "low", "repos": [{"name": "acme/shop", "stack": "node"}]}


def errors(doc):
    return [e.message for e in Draft7Validator(SCHEMA).iter_errors(doc)]


class FactorySchema(unittest.TestCase):
    def test_github_app_is_optional(self):
        self.assertEqual(errors({"version": 1, "engine": {"ref": "v1"}, "apps": [APP]}), [])

    def test_github_app_block_still_checked_when_present(self):
        ok = {"version": 1, "engine": {"ref": "v1"}, "apps": [APP], "github_app": {"app_id_secret": "FACTORY_APP_ID", "private_key_secret": "FACTORY_APP_PRIVATE_KEY"}}
        self.assertEqual(errors(ok), [])
        self.assertTrue(errors({**ok, "github_app": {"app_id_secret": "FACTORY_APP_ID"}}))

    def test_example_has_no_sign_in_settings(self):
        path = os.path.join(ENGINE, "..", "..", "software-factory", "examples", "factory.yml")
        text = open(path, encoding="utf-8").read()
        for word in ("client_id", "sign_in_helper", "stay_signed_in"):
            self.assertNotIn(word, text)
        self.assertEqual(errors(yaml.safe_load(text)), [])


if __name__ == "__main__":
    unittest.main()
