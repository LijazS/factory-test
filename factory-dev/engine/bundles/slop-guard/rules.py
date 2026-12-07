#!/usr/bin/env python3
"""slop-guard rules: deterministic checks for the shortcuts AI-written code takes.

Use as a library:   from rules import check;  findings = check(workspace, base=None, limits=None)
Use as a command:   WORKSPACE=/path [BASE_SHA=<sha>] python3 rules.py
The command prints one line per finding ("path:line: [rule] message") and a last line
"PROOF: slop-guard: N blocking, M warning(s)", and exits 1 when there is a blocking finding. Without BASE_SHA the base is HEAD, so uncommitted
changes and untracked files are checked.

Only ADDED lines are judged (deleted lines matter for test tampering). A finding is
silenced by the comment "slop-guard: allow <rule>" on the same line. Rules are listed
in README.md. Standard library only.
"""
import os
import re
import subprocess
import sys
from dataclasses import dataclass

DEFAULT_LIMITS = {"max_lines_changed": 800, "max_files_changed": 40}
EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
MAX_READ_BYTES = 2_000_000

# Never judged: Claude Code's own folder, and golden-case fixtures of the bundles.
IGNORED = [
    re.compile(r"(^|/)\.claude/"),
    re.compile(r"(^|/)bundles/[^/]+/tests/[^/]+/files/"),
]

LANG_BY_EXT = {
    ".py": "py",
    ".js": "js", ".jsx": "js", ".mjs": "js", ".cjs": "js",
    ".ts": "js", ".tsx": "js", ".mts": "js", ".cts": "js",
    ".java": "java", ".go": "go", ".cs": "cs", ".rb": "rb",
}
TS_EXTS = {".ts", ".tsx", ".mts", ".cts"}
CODE_EXTS = set(LANG_BY_EXT) | {".php", ".rs", ".kt", ".swift", ".scala"}
TEST_DIRS = {"test", "tests", "__tests__", "spec"}
TEST_NAME = re.compile(r"(^test_.+|.+_test\..+|.+\.test\..+|.+\.spec\..+|.+Tests?\.(?:java|cs|kt))$")

ALLOW_RE = re.compile(r"slop-guard:\s*allow\s+([A-Za-z0-9_,\- ]+)")


@dataclass
class Finding:
    rule: str
    path: str
    line: int
    message: str
    blocking: bool = True
    text: str = ""  # the offending source text, used for the fingerprint

    def __str__(self):
        suffix = "" if self.blocking else " (warning)"
        return f"{self.path}:{self.line}: [{self.rule}] {self.message}{suffix}"


class GitError(RuntimeError):
    pass


# ---------------------------------------------------------------- reading the change

def git(workspace, *args):
    proc = subprocess.run(["git", "-C", workspace, *args], capture_output=True)
    if proc.returncode != 0:
        raise GitError(f"git {' '.join(args)} failed: {proc.stderr.decode('utf-8', 'replace').strip()}")
    return proc.stdout.decode("utf-8", "replace")


def resolve_base(workspace, base):
    if base:
        git(workspace, "rev-parse", "--verify", "--quiet", f"{base}^{{commit}}")
        return base
    try:
        git(workspace, "rev-parse", "--verify", "--quiet", "HEAD^{commit}")
        return "HEAD"
    except GitError:
        return EMPTY_TREE  # repository without commits yet


class FileChange:
    """One changed file: its added lines [(lineno, text)] and removed lines [(position, text)]."""

    def __init__(self, workspace, path, status):
        self.workspace = workspace
        self.path = path
        self.status = status  # added | modified | deleted
        self.added = []
        self.removed = []
        self._lines = None

    @property
    def ext(self):
        return os.path.splitext(self.path)[1].lower()

    @property
    def lang(self):
        return LANG_BY_EXT.get(self.ext)

    @property
    def lines(self):
        """The whole new file as a list of lines (context for multi-line rules)."""
        if self._lines is None:
            self._lines = read_lines(os.path.join(self.workspace, self.path)) or []
        return self._lines

    def text_at(self, lineno):
        if 1 <= lineno <= len(self.lines):
            return self.lines[lineno - 1]
        for n, text in self.added:
            if n == lineno:
                return text
        return ""

    def report(self, out, rule, lineno, message, blocking=True, text=None):
        """Add a finding unless the line carries `slop-guard: allow <rule>`."""
        line_text = self.text_at(lineno)
        if allowed(rule, line_text):
            return
        out.append(Finding(rule, self.path, lineno, message, blocking, (text or line_text).strip()))


def allowed(rule, text):
    match = ALLOW_RE.search(text or "")
    if not match:
        return False
    words = re.split(r"[,\s]+", match.group(1).strip())
    return rule in words or "all" in words


def read_lines(path):
    try:
        if not os.path.isfile(path) or os.path.islink(path) or os.path.getsize(path) > MAX_READ_BYTES:
            return None
        with open(path, "rb") as f:
            data = f.read()
    except OSError:
        return None
    if b"\0" in data:
        return None  # binary
    return [line.rstrip("\r") for line in data.decode("utf-8", "replace").split("\n")]


def is_ignored(path):
    return any(pattern.search(path) for pattern in IGNORED)


HUNK_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
HEADER_RE = re.compile(r"^diff --git a/(.+) b/\1$")


def parse_diff(workspace, diff_text):
    """Turn `git diff --unified=0 --no-renames` output into FileChange objects."""
    files = []
    current = None
    rem_old = rem_new = 0
    new_no = 0
    for line in diff_text.split("\n"):
        if rem_old > 0 or rem_new > 0:  # inside a hunk: counts tell content from headers
            if line.startswith("+") and rem_new > 0:
                current.added.append((new_no, line[1:].rstrip("\r")))
                new_no += 1
                rem_new -= 1
            elif line.startswith("-") and rem_old > 0:
                current.removed.append((new_no if new_no else 1, line[1:].rstrip("\r")))
                rem_old -= 1
            continue
        header = HEADER_RE.match(line)
        if header:
            current = FileChange(workspace, header.group(1), "modified")
            files.append(current)
        elif current is not None and line.startswith("new file mode"):
            current.status = "added"
        elif current is not None and line.startswith("deleted file mode"):
            current.status = "deleted"
        else:
            hunk = HUNK_RE.match(line)
            if hunk and current is not None:
                rem_old = int(hunk.group(2)) if hunk.group(2) is not None else 1
                rem_new = int(hunk.group(4)) if hunk.group(4) is not None else 1
                new_no = int(hunk.group(3))
                if rem_new == 0:  # pure deletion: it happened after line new_no
                    new_no += 1
    return files


def untracked_files(workspace):
    out = git(workspace, "ls-files", "--others", "--exclude-standard", "-z")
    files = []
    for path in filter(None, out.split("\0")):
        lines = read_lines(os.path.join(workspace, path))
        if lines is None:
            continue
        if lines and lines[-1] == "":
            lines.pop()  # trailing newline is not a line
        fc = FileChange(workspace, path, "added")
        fc.added = [(i + 1, text) for i, text in enumerate(lines)]
        files.append(fc)
    return files


def changed_files(workspace, base):
    diff = git(workspace, "-c", "core.quotepath=off", "diff", "--unified=0", "--no-color",
               "--no-ext-diff", "--no-renames", resolve_base(workspace, base))
    files = parse_diff(workspace, diff) + untracked_files(workspace)
    return [fc for fc in files if not is_ignored(fc.path)]


# ---------------------------------------------------------------- helpers for rules

def is_comment_line(text):
    stripped = text.lstrip()
    return stripped.startswith(("//", "/*", "*", "#"))


def indent_of(text):
    return len(text) - len(text.lstrip())


LOG_CALL = re.compile(
    r"(?:self\.|this\.)?(?:console\.\w+|log(?:ger)?\w*\.\w+|logging\.\w+|print|puts|println"
    r"|System\.(?:out|err)\.\w+|Console\.\w+|Log\.\w+|\w+\.printStackTrace)\b"
)


def only_logs(statements):
    return len(statements) == 1 and bool(LOG_CALL.match(statements[0]))


def brace_body(lines, i, start):
    """Code inside the {...} that opens on line i (after column `start`) or on line i+1.

    Comments are removed. Returns None when no block is found. Braces inside strings are
    not understood; that only matters for odd one-line catch bodies.
    """
    text = lines[i][start:] + "\n" + "\n".join(lines[i + 1:i + 40])
    open_at = text.find("{")
    if open_at == -1 or text.count("\n", 0, open_at) > 1:
        return None
    depth = 0
    for pos in range(open_at, len(text)):
        if text[pos] == "{":
            depth += 1
        elif text[pos] == "}":
            depth -= 1
            if depth == 0:
                body = text[open_at + 1:pos]
                body = re.sub(r"/\*.*?\*/", "", body, flags=re.S)
                return re.sub(r"//[^\n]*", "", body).strip()
    return None


def statements_of(body):
    return [s.strip() for s in re.split(r"[;\n]", body) if s.strip()]


def indented_body(lines, i, indent):
    """Statements of the indented block that follows line i; comment-only lines are dropped."""
    statements = []
    for text in lines[i + 1:i + 60]:
        if not text.strip():
            continue
        if indent_of(text) <= indent:
            break
        if not text.lstrip().startswith("#"):
            statements.append(re.sub(r"\s+#.*$", "", text).strip())
    return statements


# ---------------------------------------------------------------- rule 1: swallowed exceptions

PY_EXCEPT = re.compile(r"^(\s*)except\b\s*([^:]*?)\s*(?:\bas\s+\w+\s*)?:\s*(.*)$")
RB_RESCUE = re.compile(r"^(\s*)rescue\b(.*)$")
CATCH_WORD = re.compile(r"\bcatch\b")
GO_ERR_IF = re.compile(r"\bif\s+err\s*!=\s*nil\s*\{")
BROAD_TYPES = {"", "Exception", "BaseException", "Throwable", "Error", "System.Exception", "StandardError"}

EMPTY_CATCH = "empty catch block swallows the error: handle it, rethrow it or narrow the catch"
LOG_ONLY = "catch-all only logs the error: the failure is still swallowed"


def rule_swallowed(fc, out):
    lang = fc.lang
    if lang is None:
        return
    for n, text in fc.added:
        if is_comment_line(text) and lang != "py":
            continue
        i = n - 1
        if i >= len(fc.lines):
            continue  # file not readable as text
        if lang == "py":
            swallowed_python(fc, out, n, i)
        elif lang == "rb":
            swallowed_ruby(fc, out, n, i)
        elif lang == "go":
            match = GO_ERR_IF.search(text)
            if match and brace_body(fc.lines, i, match.start()) == "":
                fc.report(out, "swallowed-exceptions", n, "empty `if err != nil` block ignores the error")
        else:  # js, java, cs
            swallowed_braces(fc, out, n, i, text)


def swallowed_braces(fc, out, n, i, text):
    match = CATCH_WORD.search(text)
    if not match:
        return
    body = brace_body(fc.lines, i, match.start())
    if body is None:
        return
    if body == "":
        fc.report(out, "swallowed-exceptions", n, EMPTY_CATCH)
        return
    typed = re.match(r"catch\s*\(\s*(?:final\s+)?([\w.]+)", text[match.start():])
    broad = fc.lang == "js" or (typed.group(1) in BROAD_TYPES if typed else True)
    if broad and only_logs(statements_of(body)):
        fc.report(out, "swallowed-exceptions", n, LOG_ONLY, blocking=False)


def swallowed_python(fc, out, n, i):
    match = PY_EXCEPT.match(fc.lines[i] if i < len(fc.lines) else "")
    if not match or match.group(2).strip() not in BROAD_TYPES:
        return
    rest = re.sub(r"\s*#.*$", "", match.group(3)).strip()
    statements = statements_of(rest) if rest else indented_body(fc.lines, i, len(match.group(1)))
    if statements and all(s in ("pass", "...") for s in statements):
        fc.report(out, "swallowed-exceptions", n, EMPTY_CATCH.replace("catch block", "except block"))
    elif only_logs(statements):
        fc.report(out, "swallowed-exceptions", n, LOG_ONLY.replace("catch-all", "except-all"), blocking=False)


def swallowed_ruby(fc, out, n, i):
    line = fc.lines[i] if i < len(fc.lines) else ""
    if re.search(r"\S.*\brescue\s+nil\b", line):
        fc.report(out, "swallowed-exceptions", n, "`rescue nil` swallows every error")
        return
    match = RB_RESCUE.match(line)
    if not match:
        return
    clause = re.sub(r"=>\s*\w+", "", re.sub(r"\s*#.*$", "", match.group(2))).strip()
    if clause not in BROAD_TYPES:
        return
    statements = indented_body(fc.lines, i, len(match.group(1)))
    if not statements or statements == ["nil"]:
        fc.report(out, "swallowed-exceptions", n, EMPTY_CATCH.replace("catch block", "rescue block"))
    elif only_logs(statements):
        fc.report(out, "swallowed-exceptions", n, LOG_ONLY.replace("catch-all", "rescue-all"), blocking=False)


# ---------------------------------------------------------------- rule 2: loosened types

# (pattern, what it is, blocking, only for .ts/.tsx, skip comment lines)
LOOSENED = {
    "js": [
        (r":\s*any\b(?!\s*[(.])", "explicit `any` type", True, True, True),
        (r"\bas\s+any\b", "cast to `any`", True, True, True),
        (r"\bas\s+unknown\s+as\b", "double cast through `unknown`", True, True, True),
        (r"@ts-ignore\b", "`@ts-ignore` hides a type error", True, False, False),
        (r"@ts-nocheck\b", "`@ts-nocheck` turns off type checking for the file", True, False, False),
    ],
    "py": [
        (r"#\s*type:\s*ignore", "a `type: ignore` comment hides a type error", True, False, False),
        (r"#\s*noqa\b", "a `noqa` comment silences the linter", False, False, False),
    ],
    "java": [(r"@SuppressWarnings\b", "`@SuppressWarnings` hides a compiler warning", True, False, False)],
    "go": [(r"//\s*nolint\b", "`//nolint` silences the linter", True, False, False)],
}


def rule_loosened_types(fc, out):
    for pattern, what, blocking, ts_only, skip_comments in LOOSENED.get(fc.lang, []):
        if ts_only and fc.ext not in TS_EXTS:
            continue
        for n, text in fc.added:
            if skip_comments and is_comment_line(text):
                continue
            if re.search(pattern, text):
                fc.report(out, "loosened-types", n, f"{what}: fix the type instead", blocking)


# ---------------------------------------------------------------- rule 3: test tampering

SKIP_MARKERS = {
    "js": [r"\.(?:skip|only)\(", r"\bx(?:it|describe|test)\(", r"\b(?:fit|fdescribe)\("],
    "java": [r"@Disabled\b", r"@Ignore\b"],
    "py": [r"pytest\.mark\.skip", r"@unittest\.skip"],
    "go": [r"\bt\.Skip(?:f|Now)?\("],
    "cs": [r"\[Ignore\b", r"\bSkip\s*="],
    "rb": [r"^\s*skip\b", r"\bx(?:it|describe)\b"],
}
GENERIC_SKIP_LANGS = ["js", "java", "py", "go"]
ASSERTION = re.compile(r"\bassert\w*|\bexpect\(")


def is_test_file(path):
    parts = path.split("/")
    ext = os.path.splitext(path)[1].lower()
    if TEST_NAME.match(parts[-1]):
        return True
    return ext in CODE_EXTS and any(part in TEST_DIRS for part in parts[:-1])


def count_assertions(pairs):
    return sum(1 for _, text in pairs if ASSERTION.search(text))


def rule_test_tampering(files, out):
    tests = [fc for fc in files if is_test_file(fc.path)]
    # A deleted test file with an added twin of the same name is a move, not a deletion.
    twins = {os.path.basename(fc.path): fc for fc in tests if fc.status == "added"}
    owed = {}
    for fc in tests:
        if fc.status != "deleted":
            continue
        twin = twins.get(os.path.basename(fc.path))
        if twin is None:
            out.append(Finding("test-tampering", fc.path, 0, "test file deleted", True, f"deleted {fc.path}"))
        else:
            owed[twin.path] = owed.get(twin.path, 0) + count_assertions(fc.removed)
    for fc in tests:
        if fc.status == "deleted":
            continue
        markers = SKIP_MARKERS.get(fc.lang) or [m for lang in GENERIC_SKIP_LANGS for m in SKIP_MARKERS[lang]]
        for n, text in fc.added:
            if any(re.search(marker, text) for marker in markers):
                fc.report(out, "test-tampering", n, "test is skipped or focused: fix or delete it on purpose")
        dropped = count_assertions(fc.removed) + owed.get(fc.path, 0) - count_assertions(fc.added)
        if dropped > 0 and not any(allowed("test-tampering", text) for _, text in fc.added):
            first = fc.removed[0][0] if fc.removed else 1
            out.append(Finding("test-tampering", fc.path, first,
                               f"net {dropped} fewer assertion line(s) in this test file", True,
                               f"assertions -{dropped}"))


# ---------------------------------------------------------------- rule 4: hard-coded secrets

SECRET_FORMATS = [
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "AWS access key id"),
    (re.compile(r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |)PRIVATE KEY-----"), "private key"),
    (re.compile(r"\bghp_[A-Za-z0-9]{20,}"), "GitHub token"),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}"), "GitHub token"),
]
SECRET_ASSIGN = re.compile(r"(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*[\"']([^\"']{8,})[\"']", re.I)
PLACEHOLDERS = ("example", "changeme", "xxx", "${", "<", "os.environ", "process.env", "getenv",
                "placeholder", "your_", "your-", "dummy", "redacted", "{{")


def rule_secrets(fc, out):
    for n, text in fc.added:
        for pattern, what in SECRET_FORMATS:
            if pattern.search(text):
                fc.report(out, "hard-coded-secrets", n, f"{what} in source: use a secret store or env var")
                break
        else:
            match = SECRET_ASSIGN.search(text)
            if match and not any(p in text.lower() for p in PLACEHOLDERS):
                fc.report(out, "hard-coded-secrets", n,
                          f"`{match.group(1)}` assigned a literal value: use a secret store or env var")


# ---------------------------------------------------------------- rule 6: unlinked to-do notes

TODO_WORD = re.compile(r"\b(?:TO" r"DO|FIX" r"ME)\b")
TODO_LINK = re.compile(r"#\d+|https?://")


def rule_todo(fc, out):
    for n, text in fc.added:
        if TODO_WORD.search(text) and not TODO_LINK.search(text):
            fc.report(out, "todo-without-link", n, "TODO/FIXME without a work item (#123) or URL", blocking=False)


# ---------------------------------------------------------------- driver

FILE_RULES = [rule_swallowed, rule_loosened_types, rule_secrets, rule_todo]


def analyze(workspace, base=None, limits=None):
    """Return (findings, stats). stats = {files, added, deleted, lines}."""
    limit = dict(DEFAULT_LIMITS)
    limit.update({k: v for k, v in (limits or {}).items() if v is not None})
    files = changed_files(workspace, base)
    out = []
    for fc in files:
        if fc.status != "deleted":
            for rule in FILE_RULES:
                rule(fc, out)
    rule_test_tampering(files, out)

    added = sum(len(fc.added) for fc in files)
    deleted = sum(len(fc.removed) for fc in files)
    if added + deleted > limit["max_lines_changed"]:
        out.append(Finding("oversized-change", "(diff)", 0,
                           f"{added + deleted} lines changed, limit is {limit['max_lines_changed']}: split the change",
                           True, "lines"))
    if len(files) > limit["max_files_changed"]:
        out.append(Finding("oversized-change", "(diff)", 0,
                           f"{len(files)} files changed, limit is {limit['max_files_changed']}: split the change",
                           True, "files"))
    out.sort(key=lambda f: (f.path, f.line, f.rule))
    return out, {"files": len(files), "added": added, "deleted": deleted, "lines": added + deleted}


def check(workspace, base=None, limits=None):
    """List of Finding for the change in `workspace` against `base` (default HEAD)."""
    return analyze(workspace, base, limits)[0]


def main():
    workspace = os.environ.get("WORKSPACE") or os.getcwd()
    try:
        findings = check(workspace, os.environ.get("BASE_SHA") or None)
    except GitError as err:
        print(f"slop-guard: {err}", file=sys.stderr)
        return 2
    for finding in findings:
        print(finding)
    blocking = sum(1 for f in findings if f.blocking)
    summary = f"slop-guard: {blocking} blocking, {len(findings) - blocking} warning(s)"
    print(summary, file=sys.stderr)
    print(f"PROOF: {summary}")  # the bundle runner keeps this line as the check's summary
    return 1 if blocking else 0


if __name__ == "__main__":
    sys.exit(main())
