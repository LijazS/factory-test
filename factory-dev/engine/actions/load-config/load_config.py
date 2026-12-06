"""Load factory.yml, validate it against the engine schema, write step outputs."""
import json
import os
import sys
import uuid
from pathlib import Path

import yaml
from jsonschema import Draft7Validator

DEFAULT_SCHEMA = Path(__file__).resolve().parent / ".." / ".." / "schemas" / "factory.schema.json"


def load(path):
    """Read a YAML file and return its content."""
    with open(path, encoding="utf-8") as f:
        return yaml.safe_load(f)


def validate(cfg, schema):
    """Return a list of readable messages, one per problem. Empty list means valid."""
    validator = Draft7Validator(schema)
    errors = sorted(validator.iter_errors(cfg), key=lambda e: [str(p) for p in e.absolute_path])
    messages = []
    for err in errors:
        where = ".".join(str(p) for p in err.absolute_path) or "(top level)"
        messages.append(f"{where}: {err.message}")
    return messages


def summarize(cfg):
    """Return the action outputs for a valid config."""
    repos = []
    for app in cfg["apps"]:
        for repo in app["repos"]:
            if repo["name"] not in repos:
                repos.append(repo["name"])
    return {
        "engine_ref": cfg["engine"]["ref"],
        "policy_mode": (cfg.get("policies") or {}).get("mode") or "shadow",
        "apps_csv": ",".join(app["name"] for app in cfg["apps"]),
        "repos_csv": ",".join(repos),
        "config_json": json.dumps(cfg, separators=(",", ":")),
    }


def _escape(text):
    """Escape a message for a ::error workflow command."""
    return text.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def _write_outputs(path, outputs):
    with open(path, "a", encoding="utf-8") as f:
        for key, value in outputs.items():
            if key == "config_json":
                delimiter = "EOF_" + uuid.uuid4().hex
                f.write(f"{key}<<{delimiter}\n{value}\n{delimiter}\n")
            else:
                f.write(f"{key}={value}\n")


def main():
    config_path = os.environ.get("CONFIG_PATH") or "factory.yml"
    schema_path = os.environ.get("SCHEMA_PATH") or str(DEFAULT_SCHEMA)

    try:
        cfg = load(config_path)
    except (OSError, yaml.YAMLError) as exc:
        print(f"::error file={config_path}::{_escape(f'Cannot read {config_path}: {exc}')}")
        return 1
    if not isinstance(cfg, dict):
        print(f"::error file={config_path}::{_escape('factory.yml must be a mapping at the top level')}")
        return 1

    with open(schema_path, encoding="utf-8") as f:
        schema = json.load(f)

    errors = validate(cfg, schema)
    if errors:
        for message in errors:
            print(f"::error file={config_path}::{_escape(message)}")
        return 1

    outputs = summarize(cfg)
    github_output = os.environ.get("GITHUB_OUTPUT")
    if github_output:
        _write_outputs(github_output, outputs)
    print(
        f"factory.yml ok: engine {outputs['engine_ref']}, mode {outputs['policy_mode']}, "
        f"apps [{outputs['apps_csv']}], repos [{outputs['repos_csv']}]"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
