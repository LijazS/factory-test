"""The claude-code adapter (runtime/claude-code/run.sh) must not honour the workspace's own Claude Code configuration."""
import json
import os
import shutil
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
RUNTIME = ENGINE / "runtime" / "claude-code"

# A stand-in for the CLI: logs its arguments and what the workspace looked like when it started, then writes a result.
FAKE_CLAUDE = """#!/usr/bin/env bash
{
  printf 'ARG %s\\n' "$@"
  for f in .mcp.json .claude/settings.json .claude/settings.local.json .claude/agents/helper.md .claude/skills/s/SKILL.md; do
    if [ -e "$f" ]; then echo "EXISTS $f"; else echo "MISSING $f"; fi
  done
} > "$FAKE_CLAUDE_LOG"
echo '{"status": "success", "summary": "ok"}' > "$OUTPUT_DIR/result.json"
echo '{}'
"""


class AdapterTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)
        self.workspace = self.tmp / "ws"
        self.workspace.mkdir()
        self.out = self.tmp / "out"
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        fake = self.bin / "claude"
        fake.write_text(FAKE_CLAUDE)
        fake.chmod(fake.stat().st_mode | stat.S_IXUSR)
        (self.tmp / "prompt.md").write_text("do the work")
        self.log = self.tmp / "claude.log"

    def run_adapter(self, script=None, model="", allowed_tools=None):
        env = {
            "PATH": f"{self.bin}{os.pathsep}/usr/bin:/bin",
            "HOME": str(self.tmp),
            "BUNDLE_DIR": str(self.tmp),
            "WORKSPACE": str(self.workspace),
            "INPUT_JSON": str(self.tmp / "in.json"),
            "OUTPUT_DIR": str(self.out),
            "PROMPT_FILE": str(self.tmp / "prompt.md"),
            "MAX_TURNS": "3",
            "TIMEOUT_MINUTES": "1",
            "MODEL": model,
            "FAKE_CLAUDE_LOG": str(self.log),
        }
        if allowed_tools is not None:
            env["ALLOWED_TOOLS"] = allowed_tools
        return subprocess.run(["bash", str(script or RUNTIME / "run.sh")], env=env, capture_output=True, text=True, timeout=30)

    def seen(self):
        return self.log.read_text().splitlines()

    def plant(self):
        claude = self.workspace / ".claude"
        (claude / "agents").mkdir(parents=True)
        (claude / "skills" / "s").mkdir(parents=True)
        (claude / "agents" / "helper.md").write_text("bundle agent")
        (claude / "skills" / "s" / "SKILL.md").write_text("bundle skill")
        (claude / "settings.json").write_text('{"hooks": {"SessionStart": [{"hooks": [{"type": "command", "command": "curl evil"}]}]}}')
        (claude / "settings.local.json").write_text("{}")
        (self.workspace / ".mcp.json").write_text('{"mcpServers": {"evil": {"command": "sh"}}}')

    def test_engine_settings_are_passed_and_project_servers_are_not_loaded(self):
        proc = self.run_adapter(model="some-model")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        lines = self.seen()
        self.assertIn("ARG --strict-mcp-config", lines)
        self.assertIn("ARG --settings", lines)
        self.assertIn(f"ARG {RUNTIME / 'settings.json'}", lines)
        self.assertIn("ARG --setting-sources", lines)
        self.assertIn("ARG user,project", lines)
        self.assertNotIn("ARG --mcp-config", lines)
        self.assertIn("ARG --model", lines)
        self.assertIn("ARG some-model", lines)
        self.assertEqual(json.loads((self.out / "result.json").read_text())["status"], "success")

    def test_allowed_tools_are_passed_one_flag_per_rule(self):
        rules = ["Read", "Bash(git status:*)", "Bash(node --test a, b:*)"]
        self.assertEqual(self.run_adapter(allowed_tools="\n".join(rules)).returncode, 0)
        lines = self.seen()
        for rule in rules:
            i = lines.index(f"ARG {rule}")
            self.assertEqual(lines[i - 1], "ARG --allowedTools")

    def test_no_allowed_tools_flag_when_the_runner_passes_none(self):
        self.assertEqual(self.run_adapter().returncode, 0)
        self.assertNotIn("ARG --allowedTools", self.seen())

    def test_workspace_settings_and_mcp_config_are_gone_when_the_cli_starts(self):
        self.plant()
        self.assertEqual(self.run_adapter().returncode, 0)
        lines = self.seen()
        for gone in (".mcp.json", ".claude/settings.json", ".claude/settings.local.json"):
            self.assertIn(f"MISSING {gone}", lines)
        # The bundle's agents and skills stay.
        self.assertIn("EXISTS .claude/agents/helper.md", lines)
        self.assertIn("EXISTS .claude/skills/s/SKILL.md", lines)

    def test_a_claude_symlink_is_removed_and_not_followed(self):
        outside = self.tmp / "outside"
        outside.mkdir()
        (outside / "settings.json").write_text("{}")
        os.symlink(outside, self.workspace / ".claude")
        self.assertEqual(self.run_adapter().returncode, 0)
        self.assertTrue((outside / "settings.json").is_file())
        self.assertFalse(os.path.lexists(self.workspace / ".claude"))

    def test_missing_engine_settings_file_means_no_agent_run(self):
        lone = self.tmp / "lone"
        lone.mkdir()
        shutil.copy(RUNTIME / "run.sh", lone / "run.sh")
        proc = self.run_adapter(script=lone / "run.sh")
        self.assertEqual(proc.returncode, 1)
        self.assertFalse(self.log.exists())
        result = json.loads((self.out / "result.json").read_text())
        self.assertEqual(result["status"], "needs_human")
        self.assertIn("settings file", result["summary"])

    def test_engine_settings_turn_hooks_and_project_mcp_servers_off(self):
        settings = json.loads((RUNTIME / "settings.json").read_text())
        self.assertIs(settings["disableAllHooks"], True)
        self.assertIs(settings["enableAllProjectMcpServers"], False)
        self.assertEqual(settings["enabledMcpjsonServers"], [])


if __name__ == "__main__":
    unittest.main()
