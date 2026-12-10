"""Run one bundle: resolve, check inputs, render prompt, run adapter, validate, check, enforce, write result.

Follows CONTRACTS.md sections 3, 4, 5 and 7. Any failure becomes a needs_human result, never a crash.
"""
import fnmatch
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

import yaml
from jsonschema import Draft7Validator

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "learnings"))
import learnings as team_learnings  # noqa: E402  (approved team rules, CONTRACTS.md section 41)

ENGINE_DEFAULT = Path(__file__).resolve().parents[2]
REF_PATTERN = re.compile(r"^core/([a-z0-9][a-z0-9-]*)@(\d+)$")
KEY_PATTERN = re.compile(r"\{\{\s*([A-Za-z0-9_]+)\s*\}\}")

PROMPT_FOOTER = """

---
Runner rules (always apply):
- Your output folder (OUTPUT_DIR) is: {out_dir}
- Write your final answer to this exact file: {result_file}
- It must be a JSON object with "status" (success, needs_human or failed) and "summary" (string).
  Optional keys: "next", "outputs" (object), "labels" (strings), "questions" (strings for a human),
  "changes" [{{repo, branch, pr}}], "findings" [{{fingerprint, severity, title, evidence}}],
  "checks" [{{name, passed, detail}}], "metrics".
- Use status "needs_human" with specific "questions" when you cannot finish safely.
- Do not create branches, open pull requests or push. Only edit files in the working folder; the factory publishes.
"""


class FactoryError(Exception):
    """An expected problem; the message becomes the needs_human reason."""


# ---- environment for agent-controlled code (CONTRACTS.md section 7) ---------
# The adapter and the checks run code the agent chose, so they get an allowlisted environment, never a copy of
# the runner's own: no GITHUB_TOKEN, no ACTIONS_* runtime tokens, no workflow secrets.

BASE_ENV = (
    "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "TZ", "TMPDIR", "TEMP", "TMP", "CI", "LANG", "LANGUAGE",
    "JAVA_HOME", "GOROOT", "GOPATH", "CARGO_HOME", "RUSTUP_HOME", "DOTNET_ROOT",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
    "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE",
)
BASE_PREFIXES = ("LC_",)
# Variables the runner documents for checks (section 7), plus the two optional knobs the shipped checks read.
CHECK_ENV = ("WORKSPACE", "OUTPUT_DIR", "RESULT_PATH", "INPUT_JSON", "ENGINE_PATH", "FACTORY_RESCAN_OPTIONAL",
             "FACTORY_COMMAND_TIMEOUT_S", "BASE_SHA")
# Model credentials, adapter only. Bedrock users add AWS_* (set by their credentials step); nothing is passed when absent.
MODEL_ENV = {
    "claude-code": {"names": ("ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "ANTHROPIC_MODEL"), "prefixes": ("AWS_",)},
}
TEST_PREFIXES = ("FACTORY_FAKE_", "FAKE_SCAN_")   # test-only knobs (fake adapter, fake pentest engine, fake scanner); never secrets
# A bundle's runtime.env may not name these, whatever the manifest says.
NEVER_PASS = re.compile(r"^(GITHUB_|ACTIONS_|RUNNER_|GH_TOKEN$|FACTORY_APP_|JIRA_|INPUT_)")


def _pick(environ, names=(), prefixes=()):
    return {key: value for key, value in environ.items() if key in names or (prefixes and key.startswith(tuple(prefixes)))}


def bundle_env_names(manifest):
    """The extra variable names a bundle lists in runtime.env (for example PENTEST_CREDENTIALS), minus the never-pass ones."""
    listed = (manifest.get("runtime") or {}).get("env") or []
    return [name for name in listed if isinstance(name, str) and not NEVER_PASS.match(name)]


def build_env(environ, agent="", extra_names=(), adapter=False):
    """Return the environment for the adapter (adapter=True) or for a check: the base set, the model credentials for
    the adapter only, and the names the bundle lists. Everything else in `environ` is dropped."""
    env = _pick(environ, BASE_ENV, BASE_PREFIXES + TEST_PREFIXES)
    env.setdefault("PATH", "/usr/local/bin:/usr/bin:/bin")
    env.update(_pick(environ, tuple(extra_names)))
    if adapter:
        model = MODEL_ENV.get(agent) or {}
        env.update(_pick(environ, model.get("names", ()), model.get("prefixes", ())))
    else:
        env.update(_pick(environ, CHECK_ENV))
    return env


# ---- resolve and load -------------------------------------------------------

def parse_ref(ref):
    """Return (name, major) for core/<name>@<major>."""
    match = REF_PATTERN.match(ref or "")
    if not match:
        raise FactoryError(f"Bundle reference '{ref}' is not valid; expected core/<name>@<major>, for example core/spec@1")
    return match.group(1), int(match.group(2))


def _major(manifest_path):
    data = yaml.safe_load(Path(manifest_path).read_text(encoding="utf-8"))
    return int(str(data["version"]).split(".")[0])


def resolve_bundle(use, overrides_path, engine_path):
    """Return the bundle folder: a trusted override if its major matches, else the engine copy.

    overrides_path is the staged copy of the factory repo's bundles/ folder (empty means no overrides).
    It is never the workspace, which the agent can write (issue #47).
    """
    name, major = parse_ref(use)
    if overrides_path:
        override = Path(overrides_path) / name
        if (override / "bundle.yml").is_file():
            try:
                if _major(override / "bundle.yml") == major:
                    return override
            except (OSError, yaml.YAMLError, KeyError, TypeError, ValueError) as exc:
                raise FactoryError(f"Override bundles/{name}/bundle.yml cannot be read: {exc}")
    engine_copy = Path(engine_path) / "bundles" / name
    if (engine_copy / "bundle.yml").is_file():
        return engine_copy
    raise FactoryError(f"Bundle '{use}' not found: no override in OVERRIDES_PATH (major {major}) and none in the engine")


def load_manifest(bundle_dir):
    """Read bundle.yml and validate it against bundle.schema.json."""
    path = Path(bundle_dir) / "bundle.yml"
    try:
        manifest = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as exc:
        raise FactoryError(f"Cannot read {path}: {exc}")
    schema = json.loads((ENGINE_DEFAULT / "schemas" / "bundle.schema.json").read_text(encoding="utf-8"))
    problems = _schema_errors(manifest, schema)
    if problems:
        raise FactoryError(f"{path.name} is invalid: " + "; ".join(problems))
    return manifest


def _schema_errors(data, schema):
    errors = sorted(Draft7Validator(schema).iter_errors(data), key=lambda e: [str(p) for p in e.absolute_path])
    return [f"{'.'.join(str(p) for p in e.absolute_path) or '(top level)'}: {e.message}" for e in errors]


def check_inputs(manifest, input_obj):
    """Raise when a required input is missing."""
    required = (manifest.get("inputs") or {}).get("required") or []
    missing = [key for key in required if input_obj.get(key) is None]
    if missing:
        raise FactoryError("Missing required input(s): " + ", ".join(missing))


def apply_overrides(manifest, input_obj, model):
    """Let the input pick the runtime adapter and model (factory.yml models.<role>, for example models.review).

    Input keys `runtime` and `model` (non-empty strings) replace runtime.agent and the `model` argument.
    Returns (manifest, model); the manifest is copied, never changed in place.
    """
    agent, picked = input_obj.get("runtime"), input_obj.get("model")
    if isinstance(agent, str) and agent:
        if not re.fullmatch(r"[a-z0-9-]+", agent):
            raise FactoryError(f"Input runtime '{agent}' is not a valid runtime name")
        manifest = dict(manifest, runtime=dict(manifest["runtime"], agent=agent))
    if isinstance(picked, str) and picked:
        model = picked
    return manifest, model


# ---- prompt and run directory ----------------------------------------------

def render_prompt(template, input_obj):
    """Replace {{key}} with the JSON of input[key]; unknown keys become null."""
    def replace(match):
        return json.dumps(input_obj.get(match.group(1)), indent=2, ensure_ascii=False)
    return KEY_PATTERN.sub(replace, template)


def _inside(base, rel):
    """Return base/rel, refusing paths that leave base."""
    base = Path(base).resolve()
    path = (base / rel).resolve()
    if base != path and base not in path.parents:
        raise FactoryError(f"Path '{rel}' points outside the bundle folder")
    return path


MAP_MAX_BYTES = 6000
MAP_DEPTH = 3
CONTEXT_FILES = ("AGENTS.md", "CLAUDE.md")
CONTEXT_MAX_BYTES = 2000


def repo_map(workspace):
    """A short map of the workspace for the agent: the tracked folders to depth 3 with file counts (at most
    MAP_MAX_BYTES), then the first CONTEXT_MAX_BYTES of the repo's AGENTS.md / CLAUDE.md when present."""
    proc = subprocess.run(["git", "-C", str(workspace), "ls-files", "-z"], capture_output=True, text=True)
    files = [f for f in proc.stdout.split("\0") if f] if proc.returncode == 0 else []
    counts, top = {}, []
    for path in files:
        parts = path.split("/")
        if len(parts) == 1:
            top.append(path)
        for depth in range(1, min(len(parts), MAP_DEPTH + 1)):
            key = "/".join(parts[:depth]) + "/"
            counts[key] = counts.get(key, 0) + 1
    lines = [f"# Repo map ({len(files)} tracked files, folders to depth {MAP_DEPTH})", ""]
    lines += [f"{'  ' * (key.count('/') - 1)}{key} ({n})" for key, n in sorted(counts.items())]
    lines += ["", "Top-level files: " + (", ".join(sorted(top)[:40]) or "none")]
    text = "\n".join(lines)
    if len(text.encode("utf-8")) > MAP_MAX_BYTES:
        text = text.encode("utf-8")[:MAP_MAX_BYTES].decode("utf-8", "ignore").rsplit("\n", 1)[0] + "\n... (map cut at 6 KB)"
    for name in CONTEXT_FILES:
        try:
            note = (Path(workspace) / name).read_text(encoding="utf-8", errors="replace")[:CONTEXT_MAX_BYTES]
        except OSError:
            continue
        text += f"\n\n# {name} of the repo (first {CONTEXT_MAX_BYTES} characters)\n\n{note}"
    return text + "\n"


def version_facts(bundle_dir, prompt_template):
    """What the receipt records about the code that ran (CONTRACTS section 14): sha256 of bundle.yml, sha256 of the
    bundle's prompt template as shipped (not the rendered prompt, which holds run paths), and the engine VERSION
    (the file `package.py` writes at the engine root; None in a source checkout)."""
    try:
        bundle_hash = hashlib.sha256((Path(bundle_dir) / "bundle.yml").read_bytes()).hexdigest()
    except OSError:
        bundle_hash = None
    try:
        engine = (ENGINE_DEFAULT / "VERSION").read_text(encoding="utf-8").strip() or None
    except OSError:
        engine = None
    prompt = hashlib.sha256(prompt_template.encode("utf-8")).hexdigest() if prompt_template else None
    return {"hash": bundle_hash, "prompt_sha256": prompt, "engine": engine}


def prepare_run(manifest, input_obj, bundle_dir, run_dir, model="", workspace=None, learnings_path=""):
    """Create a fresh run dir with input.json, rendered prompt.md and out/. Return the paths.

    input.json `bundle` also names the runtime adapter and model, so a workflow can write the receipt (CONTRACTS section 14).
    A prompt that uses {{repo_map}} gets the path of repo-map.md in the run dir (made from `workspace`).
    `learnings_path` is a trusted folder of approved team rules (a copy of .factory/learnings from the default branch): for the bundles
    that write code or specs its escaped, size-capped block goes into input.json `team_rules` and at the end of the prompt."""
    run_dir = Path(os.path.abspath(run_dir))
    if run_dir.exists():
        shutil.rmtree(run_dir)
    out_dir = run_dir / "out"
    out_dir.mkdir(parents=True)

    full_input = dict(input_obj)
    full_input["stage"] = manifest["stage"]
    full_input["bundle"] = {"name": manifest["name"], "version": manifest["version"],
                            "runtime": manifest["runtime"]["agent"], "model": model or ""}
    template = ""
    if manifest.get("prompt"):
        template_path = _inside(bundle_dir, manifest["prompt"])
        try:
            template = template_path.read_text(encoding="utf-8")
        except OSError as exc:
            raise FactoryError(f"Cannot read prompt {manifest['prompt']}: {exc}")
    full_input["bundle"].update(version_facts(bundle_dir, template))
    team_rules = ""
    if learnings_path and manifest["name"] in team_learnings.BUNDLES:
        team_rules, facts = team_learnings.load_block(learnings_path)
        if team_rules:
            full_input["team_rules"] = team_rules
            full_input["bundle"]["learnings_sha256"] = facts["sha256"]
    if workspace and "{{repo_map}}" in template:
        (run_dir / "repo-map.md").write_text(repo_map(workspace), encoding="utf-8")
        full_input["repo_map"] = str(run_dir / "repo-map.md")
    input_file = run_dir / "input.json"
    input_file.write_text(json.dumps(full_input, indent=2), encoding="utf-8")

    prompt = ""
    if manifest.get("prompt"):
        prompt = render_prompt(template, full_input) + team_rules + PROMPT_FOOTER.format(out_dir=out_dir, result_file=out_dir / "result.json")
    prompt_file = run_dir / "prompt.md"
    prompt_file.write_text(prompt, encoding="utf-8")
    return {"run_dir": run_dir, "out_dir": out_dir, "input_file": input_file, "prompt_file": prompt_file}


# Files in the workspace that tell Claude Code what to run: hooks, permissions and MCP servers. A pull request or a target
# repo can carry them, and `claude -p` would honour them, so the runner deletes them before the agent starts.
PROJECT_AGENT_CONFIG = (".claude", ".mcp.json")


def wipe_project_agent_config(workspace):
    """Delete <workspace>/.claude and <workspace>/.mcp.json (a symlink is removed, never followed). Return what was removed."""
    removed = []
    for name in PROJECT_AGENT_CONFIG:
        target = Path(workspace) / name
        try:
            if target.is_symlink() or target.is_file():
                target.unlink()
            elif target.is_dir():
                def make_writable(func, path, _exc):  # a read-only folder blocks deleting what is inside it
                    for fix in (os.path.dirname(path), path):
                        try:
                            os.chmod(fix, 0o700)
                        except OSError:
                            pass
                    func(path)
                shutil.rmtree(target, onerror=make_writable)
            else:
                continue
        except OSError as exc:
            raise FactoryError(f"Cannot remove {name} from the workspace before the agent runs: {exc}")
        removed.append(name)
    return removed


MODEL_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$")


def explorer_model(input_obj):
    """The model for subagents whose file name contains `explorer`: factory.yml models.explore, default haiku."""
    models = (input_obj.get("config") or {}).get("models") if isinstance(input_obj.get("config"), dict) else None
    picked = models.get("explore") if isinstance(models, dict) else None
    return picked if isinstance(picked, str) and MODEL_NAME.match(picked) else "haiku"


def with_model(text, model):
    """Set `model:` in the front matter of an agent file (replacing a line that is there)."""
    if not text.startswith("---\n") or "\n---" not in text[4:]:
        return text
    end = text.index("\n---", 4)
    front = [line for line in text[4:end].split("\n") if not line.startswith("model:")]
    return "---\n" + "\n".join(front + [f"model: {model}"]) + text[end:]


def copy_agents_and_skills(manifest, bundle_dir, workspace, input_obj=None):
    """Copy listed agents and skills into <workspace>/.claude/. Return the copied relative paths.

    An agent file named *explorer* runs on the explore model (explorer_model), which is cheaper than the main one."""
    claude = Path(workspace) / ".claude"
    copied = []
    for rel in manifest.get("agents") or []:
        src = _inside(bundle_dir, rel)
        if not src.is_file():
            raise FactoryError(f"Agent file {rel} not found in the bundle")
        dest = claude / "agents" / src.name
        dest.parent.mkdir(parents=True, exist_ok=True)
        if "explorer" in src.name:
            dest.write_text(with_model(src.read_text(encoding="utf-8"), explorer_model(input_obj or {})), encoding="utf-8")
        else:
            shutil.copyfile(src, dest)
        copied.append(f".claude/agents/{src.name}")
    for rel in manifest.get("skills") or []:
        src = _inside(bundle_dir, rel)
        if not src.is_dir():
            raise FactoryError(f"Skill folder {rel} not found in the bundle")
        dest = claude / "skills" / src.name
        shutil.copytree(src, dest, dirs_exist_ok=True)
        copied.append(f".claude/skills/{src.name}")
    return copied


# ---- tool allowlist ----------------------------------------------------------

# Headless Claude Code denies every tool that is not allowed up front, so the runner builds the list from the
# manifest (tools.shell, tools.shell_allow) and the input (the repo's own build, test and lint commands).
# Syntax: `Bash(<prefix>:*)` allows any command that starts with the prefix.
FILE_TOOLS = ("Read", "Edit", "Write", "Glob", "Grep", "Task", "Skill")
READ_ONLY_SHELL = ("git status", "git diff", "git log", "git show", "ls", "cat", "head", "tail", "wc", "grep")
COMMAND_SPLIT = re.compile(r"&&|\|\||;|\|")


def repo_command_prefixes(input_obj):
    """The repo's build, test and lint command strings, each whole and each part of a `a && b` line."""
    repo = input_obj.get("repo") if isinstance(input_obj.get("repo"), dict) else {}
    prefixes = []
    for name in ("build", "test", "lint"):
        command = repo.get(name)
        if not isinstance(command, str) or not command.strip():
            continue
        for item in [command.strip()] + [part.strip() for part in COMMAND_SPLIT.split(command)]:
            if item and item not in prefixes:
                prefixes.append(item)
    return prefixes


def allowed_tools(manifest, input_obj):
    """Return the tool rules the agent may use: file tools always; Bash only when tools.shell is `allowlist` (prefix rules)
    or `open` (plain `Bash`, any command: only for bundles whose agent job has a locked network)."""
    tools = list(FILE_TOOLS)
    declared = manifest.get("tools") or {}
    if declared.get("shell") == "open":
        tools.append("Bash")
    elif declared.get("shell") == "allowlist":
        prefixes = list(READ_ONLY_SHELL) + repo_command_prefixes(input_obj) + list(declared.get("shell_allow") or [])
        tools += [f"Bash({prefix}:*)" for prefix in dict.fromkeys(prefixes)]
    return tools


# ---- adapter and result -----------------------------------------------------

TIER_TURNS = {1: 25, 2: 60}   # max turns by the work item's tier label; factory.yml models.max_turns {"1": n, "2": n} replaces them


def max_turns(manifest, input_obj):
    """The turn limit for the adapter: the bundle's own, lowered to the tier's limit (tier:1 25, tier:2 60)."""
    own = manifest["runtime"].get("max_turns", 30)
    labels = (input_obj.get("work_item") or {}).get("labels") if isinstance(input_obj.get("work_item"), dict) else None
    tier = next((int(l[5:]) for l in labels or [] if isinstance(l, str) and re.fullmatch(r"tier:[0-9]", l)), None)
    config = input_obj.get("config") if isinstance(input_obj.get("config"), dict) else {}
    models = config.get("models") if isinstance(config.get("models"), dict) else {}
    override = models.get("max_turns") if isinstance(models.get("max_turns"), dict) else {}
    picked = override.get(str(tier))
    if isinstance(picked, int) and not isinstance(picked, bool) and picked > 0:
        return picked
    return min(own, TIER_TURNS[tier]) if tier in TIER_TURNS else own


def run_adapter(manifest, bundle_dir, workspace, paths, engine_path, model="", input_obj=None):
    """Run runtime/<agent>/run.sh. The exit code is informational; return it."""
    runtime = manifest["runtime"]
    adapter = Path(engine_path) / "runtime" / runtime["agent"] / "run.sh"
    if not adapter.is_file():
        raise FactoryError(f"Runtime adapter not found: {adapter}")
    minutes = runtime.get("timeout_minutes", 30)
    env = build_env(os.environ, runtime["agent"], bundle_env_names(manifest), adapter=True)
    env.update({
        "BUNDLE_DIR": str(bundle_dir),
        "WORKSPACE": str(workspace),
        "INPUT_JSON": str(paths["input_file"]),
        "OUTPUT_DIR": str(paths["out_dir"]),
        "PROMPT_FILE": str(paths["prompt_file"]),
        "MAX_TURNS": str(max_turns(manifest, input_obj or {})),
        "TIMEOUT_MINUTES": str(minutes),
        "MODEL": model or "",
        "ALLOWED_TOOLS": "\n".join(allowed_tools(manifest, input_obj or {})),   # one rule per line
    })
    try:
        proc = subprocess.run(["bash", str(adapter)], env=env, cwd=str(workspace), timeout=(minutes + 2) * 60)
    except subprocess.TimeoutExpired:
        raise FactoryError(f"Runtime adapter '{runtime['agent']}' did not finish within {minutes} minutes")
    return proc.returncode


def validate_result(result_path):
    """Return (result, problems). result is the parsed dict when it could be read, else None."""
    path = Path(result_path)
    if not path.is_file():
        return None, ["the bundle left no result.json"]
    try:
        result = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return None, [f"result.json is not valid JSON: {exc}"]
    schema = json.loads((ENGINE_DEFAULT / "schemas" / "result.schema.json").read_text(encoding="utf-8"))
    problems = _schema_errors(result, schema)
    return (result if isinstance(result, dict) else None), (["result.json is invalid: " + "; ".join(problems)] if problems else [])


PROOF_PREFIX = "PROOF: "


def proof_summary(stdout):
    """The text after the last stdout line that starts with `PROOF: ` (CONTRACTS section 22), or ''."""
    found = [line[len(PROOF_PREFIX):].strip() for line in str(stdout or "").splitlines() if line.startswith(PROOF_PREFIX)]
    return found[-1][:300] if found else ""


def run_checks(manifest, bundle_dir, workspace, out_dir, result_path, input_file, engine_path=None):
    """Run checks/<name>.py for each named check. Return [{name, passed, detail, summary?}].

    summary is the last `PROOF: ` line the check printed (left out when there is none)."""
    results = []
    env = build_env(os.environ, extra_names=bundle_env_names(manifest))
    env.update(WORKSPACE=str(workspace), OUTPUT_DIR=str(out_dir), RESULT_PATH=str(result_path),
               INPUT_JSON=str(input_file), ENGINE_PATH=str(engine_path or ENGINE_DEFAULT))
    for name in manifest.get("checks") or []:
        script = Path(bundle_dir) / "checks" / f"{name}.py"
        if not script.is_file():
            results.append({"name": name, "passed": False, "detail": f"checks/{name}.py not found"})
            continue
        try:
            proc = subprocess.run([sys.executable, str(script)], env=env, cwd=str(workspace),
                                  capture_output=True, text=True, timeout=900)
            passed = proc.returncode == 0
            full = (proc.stdout + proc.stderr).strip()
            detail = "\n".join(full.splitlines()[-15:])[-1500:]   # short tail for the status comment
            summary = proof_summary(proc.stdout)
            # The Actions log gets more (the last 40 lines), so a failed check can be read there.
            print(f"check {name}: {'passed' if passed else 'FAILED'}" + ("\n" + "\n".join(full.splitlines()[-40:]) if not passed and full else ""))
        except subprocess.TimeoutExpired:
            passed, detail, summary = False, "timed out after 15 minutes", ""
            print(f"check {name}: FAILED ({detail})")
        results.append({"name": name, "passed": passed, "detail": detail, **({"summary": summary} if summary else {})})
    return results


# ---- permissions ------------------------------------------------------------

def glob_to_regex(pattern):
    """Translate a path glob to a regex: ** crosses folders, * and ? stay inside one folder."""
    out, i = "", 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out += "(?:.*/)?"
            i += 3
        elif pattern.startswith("**", i):
            out += ".*"
            i += 2
        elif pattern[i] == "*":
            out += "[^/]*"
            i += 1
        elif pattern[i] == "?":
            out += "[^/]"
            i += 1
        else:
            out += re.escape(pattern[i])
            i += 1
    return re.compile(out + r"\Z")


def is_denied(path, deny_paths):
    return any(glob_to_regex(p).match(path) for p in deny_paths)


def _git(workspace, *args):
    proc = subprocess.run(["git", "-C", str(workspace), *args], capture_output=True, text=True)
    if proc.returncode != 0:
        raise FactoryError(f"Cannot inspect workspace changes (git {args[0]}): {proc.stderr.strip()}")
    return proc.stdout


def workspace_changes(workspace):
    """Return {path: (lines, digest)} for every file changed against HEAD, untracked files included."""
    status = _git(workspace, "status", "--porcelain", "-z", "-uall").split("\0")
    paths, i = [], 0
    while i < len(status):
        entry = status[i]
        i += 1
        if len(entry) < 4:
            continue
        paths.append(entry[3:])
        if entry[0] in "RC":  # the next field is the original path
            i += 1
    lines = {}
    try:
        for record in _git(workspace, "diff", "--numstat", "--no-renames", "-z", "HEAD").split("\0"):
            parts = record.split("\t", 2)
            if len(parts) == 3:
                added, deleted, path = parts
                lines[path] = (int(added) + int(deleted)) if added.isdigit() and deleted.isdigit() else 0
    except FactoryError:
        pass  # no commits yet: count file lines below
    changes = {}
    for path in paths:
        file = Path(workspace) / path
        data = file.read_bytes() if file.is_file() else b""
        count = lines.get(path, data.count(b"\n") + (1 if data and not data.endswith(b"\n") else 0))
        changes[path] = (count, hashlib.sha1(data).hexdigest())
    return changes


def _has_limits(permissions):
    return bool(permissions) and bool(
        (permissions.get("can_edit") or {}).get("deny_paths")
        or permissions.get("max_files_changed") is not None
        or permissions.get("max_lines_changed") is not None
    )


def with_policy_denies(permissions, input_obj):
    """Add factory.yml policies.never_edit to the bundle's deny_paths (company rules can only narrow)."""
    policy = ((input_obj.get("config") or {}).get("policies") or {}).get("never_edit") or []
    if not policy:
        return permissions
    merged = dict(permissions)
    can_edit = dict(merged.get("can_edit") or {})
    can_edit["deny_paths"] = list(can_edit.get("deny_paths") or []) + [p for p in policy if isinstance(p, str)]
    merged["can_edit"] = can_edit
    return merged


def enforce_permissions(permissions, workspace, before=None):
    """Return a list of violations for changes made since the `before` snapshot."""
    if not _has_limits(permissions):
        return []
    before = before or {}
    after = workspace_changes(workspace)
    changed = {path: value for path, value in after.items() if before.get(path) != value}
    violations = []
    denied = sorted(p for p in changed if is_denied(p, (permissions.get("can_edit") or {}).get("deny_paths") or []))
    if denied:
        violations.append("touched denied path(s): " + ", ".join(denied))
    max_files = permissions.get("max_files_changed")
    if max_files is not None and len(changed) > max_files:
        violations.append(f"changed {len(changed)} files, limit is {max_files}")
    max_lines = permissions.get("max_lines_changed")
    total = sum(value[0] for value in changed.values())
    if max_lines is not None and total > max_lines:
        violations.append(f"changed {total} lines, limit is {max_lines}")
    return violations


# ---- budget -----------------------------------------------------------------

def _usd(value):
    return f"${value:.2f}" if value >= 0.01 else f"${value:.4f}"


def over_budget(result, input_obj):
    """Return "over budget ($x > $y)" when metrics.cost_usd exceeds config.budgets.per_run_usd, else ""."""
    config = input_obj.get("config")
    budgets = config.get("budgets") if isinstance(config, dict) else None
    limit = budgets.get("per_run_usd") if isinstance(budgets, dict) else None
    metrics = result.get("metrics")
    cost = metrics.get("cost_usd") if isinstance(metrics, dict) else None
    numbers = [v for v in (limit, cost) if isinstance(v, (int, float)) and not isinstance(v, bool)]
    if len(numbers) == 2 and cost > limit:
        return f"over budget ({_usd(cost)} > {_usd(limit)})"
    return ""


# ---- finalize and main ------------------------------------------------------

def needs_human(result, reason):
    """Return a needs_human copy of result (or a new one) that keeps the bundle's summary."""
    result = dict(result or {})
    original = result.get("summary") if isinstance(result.get("summary"), str) else ""
    note = f"Needs human: {reason}"
    result["status"] = "needs_human"
    result["summary"] = f"{original}\n\n{note}" if original else note
    result.pop("next", None)
    return result


def finalize(result, problems, out_dir):
    """Turn problems into needs_human, write out/result.json, return the final result."""
    if problems:
        result = needs_human(result, "; ".join(problems))
    path = Path(out_dir) / "result.json"
    path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def _execute(bundle_ref, input_path, engine_path, workspace, model, run_dir, overrides_path="", learnings_path=""):
    bundle_dir = resolve_bundle(bundle_ref, overrides_path, engine_path)
    manifest = load_manifest(bundle_dir)
    try:
        input_obj = json.loads(Path(input_path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise FactoryError(f"Cannot read input JSON {input_path}: {exc}")
    if not isinstance(input_obj, dict):
        raise FactoryError("Input JSON must be an object")
    check_inputs(manifest, input_obj)
    manifest, model = apply_overrides(manifest, input_obj, model)

    paths = prepare_run(manifest, input_obj, bundle_dir, run_dir, model, workspace, learnings_path)
    # Script bundles run no agent. For the others, drop the repo's own agent config first, then copy in the bundle's.
    if manifest["runtime"]["agent"] != "script":
        removed = wipe_project_agent_config(workspace)
        if removed:
            print("removed from the workspace before the agent ran: " + ", ".join(removed))
    copy_agents_and_skills(manifest, bundle_dir, workspace, input_obj)
    permissions = with_policy_denies(manifest.get("permissions") or {}, input_obj)
    before = workspace_changes(workspace) if _has_limits(permissions) else {}

    code = run_adapter(manifest, bundle_dir, workspace, paths, engine_path, model, input_obj)
    print(f"adapter {manifest['runtime']['agent']} exited with {code}")

    result_path = paths["out_dir"] / "result.json"
    result, problems = validate_result(result_path)
    if problems:
        return finalize(result, problems, paths["out_dir"])

    over = over_budget(result, input_obj)
    if over and result["status"] == "success":
        return finalize(result, [over], paths["out_dir"])

    if result["status"] == "success":
        checks = run_checks(manifest, bundle_dir, workspace, paths["out_dir"], result_path, paths["input_file"],
                            engine_path)
        if checks:
            result["checks"] = list(result.get("checks") or []) + checks
        failed = [c["name"] for c in checks if not c["passed"]]
        if failed:
            problems.append("check(s) failed: " + ", ".join(failed))
        problems += enforce_permissions(permissions, workspace, before)
    return finalize(result, problems, paths["out_dir"])


def run_bundle(bundle_ref, input_path, engine_path, workspace, model="", runner_temp=None, overrides_path="", learnings_path=""):
    """Run a bundle and always leave a result. Return (result_path, result)."""
    try:
        name = parse_ref(bundle_ref)[0]
    except FactoryError:
        name = "unknown"
    run_dir = Path(runner_temp or tempfile.gettempdir()) / "factory-run" / name
    try:
        result = _execute(bundle_ref, input_path, engine_path, workspace, model, run_dir, overrides_path, learnings_path)
    except FactoryError as exc:
        result = needs_human(None, str(exc))
    except Exception as exc:  # last resort: never crash the workflow
        result = needs_human(None, f"unexpected error: {type(exc).__name__}: {exc}")
    if not (run_dir / "out" / "result.json").is_file() or result.get("status") == "needs_human":
        (run_dir / "out").mkdir(parents=True, exist_ok=True)
        finalize(result, [], run_dir / "out")
    return run_dir / "out" / "result.json", result


def _write_outputs(path, outputs):
    with open(path, "a", encoding="utf-8") as f:
        for key, value in outputs.items():
            delimiter = "EOF_" + uuid.uuid4().hex
            f.write(f"{key}<<{delimiter}\n{value}\n{delimiter}\n")


def main():
    result_path, result = run_bundle(
        os.environ.get("BUNDLE", ""),
        os.environ.get("INPUT_PATH", ""),
        os.environ.get("ENGINE_PATH") or str(ENGINE_DEFAULT),
        os.environ.get("WORKSPACE") or os.environ.get("GITHUB_WORKSPACE") or os.getcwd(),
        os.environ.get("MODEL", ""),
        os.environ.get("RUNNER_TEMP"),
        os.environ.get("OVERRIDES_PATH", ""),
        os.environ.get("LEARNINGS_PATH", ""),
    )
    outputs = {
        "result_path": str(result_path),
        "status": result["status"],
        "next_stage": result.get("next", ""),
        "summary": result.get("summary", ""),
    }
    github_output = os.environ.get("GITHUB_OUTPUT")
    if github_output:
        _write_outputs(github_output, outputs)
    print(f"bundle {os.environ.get('BUNDLE')}: {outputs['status']} - {outputs['summary']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
