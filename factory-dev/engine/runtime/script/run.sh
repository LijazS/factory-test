#!/usr/bin/env bash
# script adapter (CONTRACTS.md section 5): runs the bundle's main.py (deterministic bundles such as intake).
# Env: BUNDLE_DIR WORKSPACE INPUT_JSON OUTPUT_DIR PROMPT_FILE MAX_TURNS TIMEOUT_MINUTES MODEL.
set -uo pipefail

mkdir -p "$OUTPUT_DIR"
cd "$WORKSPACE" || exit 1
timeout "${TIMEOUT_MINUTES:-30}m" python3 "$BUNDLE_DIR/main.py"
code=$?

if [ ! -f "$OUTPUT_DIR/result.json" ]; then
  python3 - "$OUTPUT_DIR/result.json" "main.py exited with code $code without writing result.json." <<'PY'
import json, sys
json.dump({"status": "needs_human", "summary": sys.argv[2]}, open(sys.argv[1], "w"), indent=2)
PY
fi
exit "$code"
