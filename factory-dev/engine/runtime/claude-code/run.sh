#!/usr/bin/env bash
# claude-code adapter (CONTRACTS.md section 5): Claude Code headless with a turn limit and a wall-clock timeout.
# Env: BUNDLE_DIR WORKSPACE INPUT_JSON OUTPUT_DIR PROMPT_FILE MAX_TURNS TIMEOUT_MINUTES MODEL (may be empty).
set -uo pipefail

mkdir -p "$OUTPUT_DIR"

# Write a needs_human result unless the agent already left one.
fallback_result() {
  [ -f "$OUTPUT_DIR/result.json" ] && return 0
  python3 - "$OUTPUT_DIR/result.json" "$1" <<'PY'
import json, sys
json.dump({"status": "needs_human", "summary": sys.argv[2]}, open(sys.argv[1], "w"), indent=2)
PY
}

if ! command -v claude >/dev/null 2>&1; then
  fallback_result "The claude CLI is not installed on this runner, so the agent could not run."
  exit 1
fi

args=(--max-turns "$MAX_TURNS" --output-format json --permission-mode acceptEdits)
if [ -n "${MODEL:-}" ]; then
  args+=(--model "$MODEL")
fi

cd "$WORKSPACE" || exit 1
timeout "${TIMEOUT_MINUTES}m" claude -p "$(cat "$PROMPT_FILE")" "${args[@]}" > "$OUTPUT_DIR/claude.json"
code=$?

if [ "$code" -eq 124 ]; then
  fallback_result "The agent timed out after ${TIMEOUT_MINUTES} minutes without writing result.json."
else
  fallback_result "The agent finished (exit code $code) without writing result.json."
fi
exit "$code"
