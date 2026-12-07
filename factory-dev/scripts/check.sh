#!/usr/bin/env bash
# The single local check: run before every commit. Exit non-zero on any failure.
# Needs python3 with pyyaml + jsonschema, and node. actionlint and zizmor run only if installed.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

step() { printf '\n== %s ==\n' "$1"; }

step "Python unit tests"
if compgen -G "factory-dev/engine/tests/test*.py" >/dev/null || compgen -G "factory-dev/engine/tests/**/test*.py" >/dev/null; then
  python3 -m unittest discover -s factory-dev/engine/tests -v
else
  echo "skipped (no python tests in factory-dev/engine/tests)"
fi

step "Node tests"
if [ -n "$(find factory-dev/engine/tests \( -name '*.test.js' -o -name '*.test.mjs' \) 2>/dev/null | head -n 1)" ]; then
  node --test "factory-dev/engine/tests/**/*.test.js" "factory-dev/engine/tests/**/*.test.mjs"
else
  echo "skipped (no node test files in factory-dev/engine/tests)"
fi

step "GitHub App tests"
if compgen -G "factory-dev/github-app/auth-helper/tests/*.test.mjs" >/dev/null; then
  node --test "factory-dev/github-app/auth-helper/tests/*.test.mjs"
else
  echo "skipped (no test files in factory-dev/github-app/auth-helper/tests)"
fi

step "Dashboard tests"
if compgen -G "factory-dev/dashboard/tests/*.test.js" >/dev/null; then
  node --test "factory-dev/dashboard/tests/*.test.js"
  bash factory-dev/dashboard/tests/check-site-files.sh factory-dev/dashboard --source
else
  echo "skipped (no test files in factory-dev/dashboard/tests)"
fi

step "Schema and configs"
python3 - <<'PY'
import json, sys
import yaml
from jsonschema import Draft7Validator

schema = json.load(open("factory-dev/engine/schemas/factory.schema.json"))
Draft7Validator.check_schema(schema)
print("schema: valid draft-07")
bad = False
for path in ["factory-dev/template/factory.yml", "factory-dev/dogfood/factory.yml", "software-factory/examples/factory.yml"]:
    errors = list(Draft7Validator(schema).iter_errors(yaml.safe_load(open(path))))
    for e in errors:
        print(f"{path}: {'/'.join(map(str, e.path))}: {e.message}")
    print(f"{path}: {'FAIL' if errors else 'ok'}")
    bad = bad or bool(errors)
sys.exit(1 if bad else 0)
PY

step "YAML parse (workflows and issue templates)"
python3 - <<'PY'
import pathlib, sys
import yaml

dirs = [
    ".github/workflows",
    "factory-dev/template/.github/workflows",
    "factory-dev/template/.github/ISSUE_TEMPLATE",
    "software-factory/examples/ISSUE_TEMPLATE",
]
bad = False
count = 0
for d in dirs:
    for p in sorted(pathlib.Path(d).glob("*")):
        if p.suffix not in (".yml", ".yaml"):
            continue
        count += 1
        try:
            yaml.safe_load(p.read_text())
        except yaml.YAMLError as e:
            print(f"{p}: FAIL {e}")
            bad = True
print(f"parsed {count} files" + (" with errors" if bad else ", all ok"))
sys.exit(1 if bad else 0)
PY

step "actionlint"
if command -v actionlint >/dev/null 2>&1; then
  actionlint .github/workflows/*.yml factory-dev/template/.github/workflows/*.yml
  echo ok
else
  echo "skipped (not installed)"
fi

step "zizmor"
if command -v zizmor >/dev/null 2>&1; then
  zizmor --format plain .github/workflows
else
  echo "skipped (not installed)"
fi

printf '\nAll checks passed.\n'
