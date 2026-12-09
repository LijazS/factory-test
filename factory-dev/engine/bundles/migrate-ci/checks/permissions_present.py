#!/usr/bin/env python3
"""migrate-ci check `permissions_present`: the logic is in engine/migrate/verify.py (shared with runtime/local.py).

Env from the runner: WORKSPACE, RESULT_PATH, INPUT_JSON, ENGINE_PATH. Exit 0 = passed.
"""
import os
import sys
from pathlib import Path

ENGINE = Path(os.environ.get("ENGINE_PATH") or Path(__file__).resolve().parents[3])
sys.path.insert(0, str(ENGINE))

from migrate import verify  # noqa: E402

sys.exit(verify.run_cli("permissions_present"))
