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

# The workspace can be a pull request or a target repo, so its own Claude Code configuration is not trusted: hooks,
# permission rules and MCP servers in it would run with the agent's rights. The runner already deletes .claude/ and
# .mcp.json before it copies the bundle's agents and skills in; this repeats the delete for the settings files right
# before the CLI starts, so the adapter is safe on its own. Then the CLI is told to
#   - take its settings from the engine file next to this script (--settings; it outranks project and local settings,
#     and turns all hooks off),
#   - load no MCP server except those named with --mcp-config (none are) (--strict-mcp-config).
# The "project" setting source stays because the bundle's agents and skills are copied into <workspace>/.claude/ and
# are only found through it. That is safe because no settings file is left in that folder at this point.
cd "$WORKSPACE" || exit 1
[ -L ".claude" ] && rm -f -- ".claude"      # a link would send the deletes below somewhere else
rm -rf -- ".mcp.json" ".claude/settings.json" ".claude/settings.local.json"

settings_file="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/settings.json"
if [ ! -f "$settings_file" ]; then
  fallback_result "The engine settings file $settings_file is missing, so the agent was not started."
  exit 1
fi

# OUTPUT_DIR (where result.json goes) and the input file live outside the workspace, in the runner's temp folder.
# In headless mode the CLI only reads and writes inside the working directory unless a folder is added with
# --add-dir; without it the agent cannot write result.json and the run ends needs_human.
args=(--max-turns "$MAX_TURNS" --output-format json --permission-mode acceptEdits
      --setting-sources user,project --settings "$settings_file" --strict-mcp-config
      --add-dir "$OUTPUT_DIR")
input_dir="$(dirname "${INPUT_JSON:-$OUTPUT_DIR/x}")"
[ "$input_dir" != "$OUTPUT_DIR" ] && args+=(--add-dir "$input_dir")
# Headless mode denies every tool that is not allowed up front (a Bash call just fails). The runner computes the list
# from the bundle's tools.shell / tools.shell_allow and the repo's own commands and passes it one rule per line.
# One --allowedTools per rule, so a comma or space inside a command cannot split it. Unset = no flag (adapter run alone).
while IFS= read -r rule; do
  [ -n "$rule" ] && args+=(--allowedTools "$rule")
done <<< "${ALLOWED_TOOLS:-}"
if [ -n "${MODEL:-}" ]; then
  args+=(--model "$MODEL")
fi

timeout "${TIMEOUT_MINUTES}m" claude -p "$(cat "$PROMPT_FILE")" "${args[@]}" > "$OUTPUT_DIR/claude.json"
code=$?

# One diagnostic line from the CLI's own summary (never the prompt or any secret): how it ended and its last words.
python3 - "$OUTPUT_DIR/claude.json" >&2 <<'PY' || true
import json, sys
try:
    cli = json.load(open(sys.argv[1]))
    if isinstance(cli, list):
        cli = cli[-1] if cli else {}
    text = str(cli.get("result", ""))[:400].replace("\n", " ")
    print(f"claude: subtype={cli.get('subtype')} is_error={cli.get('is_error')} turns={cli.get('num_turns')} result={text!r}")
except Exception as exc:
    print(f"claude: no readable summary ({type(exc).__name__})")
PY

if [ "$code" -eq 124 ]; then
  fallback_result "The agent timed out after ${TIMEOUT_MINUTES} minutes without writing result.json."
else
  fallback_result "The agent finished (exit code $code) without writing result.json."
fi

# Copy cost, tokens, turns and duration from the CLI's JSON into result.metrics (only the fields that exist).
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
    "cache_read_tokens": usage.get("cache_read_input_tokens"),
    "cache_creation_tokens": usage.get("cache_creation_input_tokens"),
    "turns": cli.get("num_turns"),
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
