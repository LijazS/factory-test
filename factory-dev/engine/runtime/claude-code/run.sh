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

# Copy cost, tokens and duration from the CLI's JSON into result.metrics (only the fields that exist).
add_metrics() {
  [ -f "$OUTPUT_DIR/claude.json" ] && [ -f "$OUTPUT_DIR/result.json" ] || return 0
  python3 - "$OUTPUT_DIR/claude.json" "$OUTPUT_DIR/result.json" <<'PY' || true
import json, sys
try:
    cli = json.load(open(sys.argv[1]))
    result = json.load(open(sys.argv[2]))
    if isinstance(cli, list):  # some CLI versions print an event list; the last item is the summary
        cli = cli[-1] if cli else {}
    assert isinstance(cli, dict) and isinstance(result, dict)
except Exception:
    sys.exit(0)
usage = cli.get("usage") if isinstance(cli.get("usage"), dict) else {}
found = {
    "cost_usd": cli.get("total_cost_usd"),
    "input_tokens": usage.get("input_tokens"),
    "output_tokens": usage.get("output_tokens"),
    "duration_s": cli["duration_ms"] / 1000 if isinstance(cli.get("duration_ms"), (int, float)) else None,
}
found = {k: v for k, v in found.items() if isinstance(v, (int, float)) and not isinstance(v, bool)}
if found:
    metrics = result.get("metrics") if isinstance(result.get("metrics"), dict) else {}
    metrics.update(found)
    result["metrics"] = metrics
    json.dump(result, open(sys.argv[2], "w"), indent=2)
PY
}
add_metrics
exit "$code"
