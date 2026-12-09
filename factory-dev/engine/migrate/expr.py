"""Small pieces the converter shares: predefined variables, secret detection, durations and `rules:if` expressions."""
import math
import re

from .report import APPROXIMATED, MAPPED, UNMAPPED


class Unmappable(Exception):
    pass


# ---- predefined variables ---------------------------------------------------
# name -> dict(expr=GitHub expression, status, note) or dict(literal=value, ...) or dict(shell=snippet, ...).
# `expr` is put in the job `env:` as `NAME: ${{ expr }}`, so scripts keep using `$NAME` unchanged.
# `shell` is a bash snippet that replaces `$NAME` in script text (no expression exists).
PREDEFINED = {
    "CI_COMMIT_SHA": dict(expr="github.sha", status=MAPPED),
    "CI_COMMIT_SHORT_SHA": dict(shell="${GITHUB_SHA::8}", status=APPROXIMATED,
                                note="Set by a step through $GITHUB_ENV (first 8 characters of the SHA); not available in non-script fields."),
    "CI_COMMIT_BEFORE_SHA": dict(expr="github.event.before", status=APPROXIMATED, note="Only set on push events."),
    "CI_COMMIT_REF_NAME": dict(expr="github.ref_name", status=MAPPED),
    "CI_COMMIT_REF_SLUG": dict(expr="github.ref_name", status=APPROXIMATED,
                               note="GitLab lower-cases the name and turns other characters into '-'; github.ref_name does not."),
    "CI_COMMIT_BRANCH": dict(expr="github.ref_name", status=APPROXIMATED,
                             note="GitLab leaves it empty on tag pipelines; github.ref_name is also set there."),
    "CI_COMMIT_TAG": dict(expr="github.ref_name", status=APPROXIMATED,
                          note="GitLab leaves it empty on branch pipelines; github.ref_name is also set there."),
    "CI_COMMIT_MESSAGE": dict(expr="github.event.head_commit.message", status=APPROXIMATED, note="Only set on push events."),
    "CI_DEFAULT_BRANCH": dict(expr="github.event.repository.default_branch", status=MAPPED),
    "CI_PROJECT_DIR": dict(expr="github.workspace", status=MAPPED),
    "CI_PROJECT_NAME": dict(expr="github.event.repository.name", status=MAPPED),
    "CI_PROJECT_PATH": dict(expr="github.repository", status=MAPPED),
    "CI_PROJECT_NAMESPACE": dict(expr="github.repository_owner", status=MAPPED),
    "CI_PROJECT_ID": dict(expr="github.repository_id", status=APPROXIMATED, note="GitHub's numeric repository id, not GitLab's."),
    "CI_PROJECT_URL": dict(expr="format('{0}/{1}', github.server_url, github.repository)", status=MAPPED),
    "CI_REPOSITORY_URL": dict(expr="format('{0}/{1}.git', github.server_url, github.repository)", status=APPROXIMATED,
                              note="GitLab's URL carries job credentials; this one does not."),
    "CI_SERVER_URL": dict(expr="github.server_url", status=MAPPED),
    "CI_PIPELINE_ID": dict(expr="github.run_id", status=APPROXIMATED, note="Run id; one workflow run, not one GitLab pipeline."),
    "CI_PIPELINE_IID": dict(expr="github.run_number", status=APPROXIMATED, note="Run number."),
    "CI_PIPELINE_URL": dict(expr="format('{0}/{1}/actions/runs/{2}', github.server_url, github.repository, github.run_id)",
                            status=APPROXIMATED, note="Link to the workflow run."),
    "CI_PIPELINE_SOURCE": dict(expr="github.event_name", status=APPROXIMATED,
                               note="Values differ: push, pull_request (GitLab: merge_request_event), schedule, workflow_dispatch (web)."),
    "CI_JOB_NAME": dict(expr="github.job", status=APPROXIMATED, note="The GitHub job id, which can differ from the GitLab job name."),
    "CI_JOB_URL": dict(expr="format('{0}/{1}/actions/runs/{2}', github.server_url, github.repository, github.run_id)",
                       status=APPROXIMATED, note="Link to the workflow run (GitHub has no per-job URL in the context)."),
    "CI_JOB_TOKEN": dict(expr="secrets.GITHUB_TOKEN", status=APPROXIMATED, perm="contents: read",
                         note="The workflow token; its rights come from the job's `permissions`, set by hand."),
    "CI_REGISTRY": dict(literal="ghcr.io", status=APPROXIMATED, note="GitHub Container Registry; change it if images live elsewhere."),
    "CI_REGISTRY_IMAGE": dict(expr="format('ghcr.io/{0}', github.repository)", status=APPROXIMATED, perm="packages: write",
                              note="ghcr.io image names must be lower case, but github.repository keeps the repository's capitals (not lower-cased here). Rename the repository, or lower-case the name in a step, if it has capitals."),
    "CI_REGISTRY_USER": dict(expr="github.actor", status=APPROXIMATED, perm="packages: write"),
    "CI_REGISTRY_PASSWORD": dict(expr="secrets.GITHUB_TOKEN", status=APPROXIMATED, perm="packages: write",
                                 note="Uses the workflow token with `packages: write`."),
    "CI_MERGE_REQUEST_IID": dict(expr="github.event.pull_request.number", status=MAPPED),
    "CI_MERGE_REQUEST_ID": dict(expr="github.event.pull_request.id", status=APPROXIMATED),
    "CI_MERGE_REQUEST_TITLE": dict(expr="github.event.pull_request.title", status=MAPPED),
    "CI_MERGE_REQUEST_SOURCE_BRANCH_NAME": dict(expr="github.head_ref", status=MAPPED),
    "CI_MERGE_REQUEST_TARGET_BRANCH_NAME": dict(expr="github.base_ref", status=MAPPED),
    "GITLAB_USER_LOGIN": dict(expr="github.actor", status=APPROXIMATED),
}
BUILTIN_SAME = {"CI"}   # GitHub sets CI=true itself


def is_predefined_name(name):
    return name in BUILTIN_SAME or name.startswith(("CI_", "GITLAB_"))


# ---- secrets ---------------------------------------------------------------

SECRET_NAME = re.compile(r"(?i)(^|_)(token|secret|passw(or)?d|pwd|passphrase|api_?key|private_?key|access_?key|credentials?|"
                         r"auth|signing_?key|client_?secret)(_|$)")
FILE_VAR_NAME = re.compile(r"(?i)(^KUBECONFIG$|_FILE$|_CERT$|_PEM$|_KEYFILE$)")
SECRET_VALUE = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|glpat-[\w-]{10,}|"
                          r"xox[abp]-[\w-]{10,}|sk-[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|://[^/\s:@$]+:[^/\s@$]+@")


def looks_secret(name, value):
    """True when the variable name or its literal value looks like a credential."""
    if SECRET_NAME.search(name or ""):
        return True
    return bool(isinstance(value, str) and SECRET_VALUE.search(value))


def looks_file_var(name):
    return bool(FILE_VAR_NAME.search(name or ""))


# ---- durations ---------------------------------------------------------------

_UNIT = {"d": 1440, "day": 1440, "days": 1440, "h": 60, "hr": 60, "hrs": 60, "hour": 60, "hours": 60,
         "m": 1, "min": 1, "mins": 1, "minute": 1, "minutes": 1, "s": 1 / 60, "sec": 1 / 60, "secs": 1 / 60,
         "second": 1 / 60, "seconds": 1 / 60, "w": 10080, "week": 10080, "weeks": 10080,
         "month": 43200, "months": 43200, "y": 525600, "year": 525600, "years": 525600}


def parse_minutes(text):
    """'1h 30m', '90 minutes', '3 hours 30 minutes', 3600 (seconds) -> whole minutes, or None when not understood."""
    if isinstance(text, (int, float)):
        return max(1, math.ceil(text / 60))
    parts = re.findall(r"(\d+(?:\.\d+)?)\s*([a-zA-Z]+)", str(text))
    if not parts or re.sub(r"(\d+(?:\.\d+)?)\s*([a-zA-Z]+)|[\s,]|and", "", str(text)):
        return None
    total = 0.0
    for number, unit in parts:
        if unit.lower() not in _UNIT:
            return None
        total += float(number) * _UNIT[unit.lower()]
    return max(1, math.ceil(total))


# ---- rules:if translation ----------------------------------------------------

TOKEN_RE = re.compile(r"""\s*(?:(?P<var>\$[A-Za-z_][A-Za-z0-9_]*)|(?P<str>"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|
    (?P<re>/(?:[^/\\]|\\.)*/[a-z]*)|(?P<op>==|!=|=~|!~|&&|\|\||\(|\)|!)|(?P<null>null\b))""", re.X)

EVENT_FOR_SOURCE = {
    "push": ("push", "push", None),
    "merge_request_event": ("pull_request", "pull_request", None),
    "external_pull_request_event": ("pull_request", "pull_request", None),
    "schedule": ("schedule", "schedule", "Add the cron under `on.schedule`; GitLab keeps schedules in its UI."),
    "web": ("workflow_dispatch", "workflow_dispatch", None),
    "api": ("workflow_dispatch", "workflow_dispatch", "GitLab API/trigger runs map to workflow_dispatch (or repository_dispatch)."),
    "trigger": ("workflow_dispatch", "workflow_dispatch", "GitLab API/trigger runs map to workflow_dispatch (or repository_dispatch)."),
    "pipeline": ("workflow_dispatch", "workflow_dispatch", "Multi-project pipelines map to workflow_dispatch or workflow_run."),
    "parent_pipeline": ("workflow_dispatch", "workflow_dispatch", "Child pipelines have no direct equivalent."),
}


def _parse(text):
    tokens, pos = [], 0
    text = text.strip()
    while pos < len(text):
        m = TOKEN_RE.match(text, pos)
        if not m or m.end() == pos:
            raise Unmappable(f"cannot read '{text[pos:pos + 20]}'")
        kind = m.lastgroup
        tokens.append((kind, m.group(kind)))
        pos = m.end()
        while pos < len(text) and text[pos].isspace():
            pos += 1
    idx = [0]

    def peek():
        return tokens[idx[0]] if idx[0] < len(tokens) else (None, None)

    def take():
        tok = peek()
        idx[0] += 1
        return tok

    def parse_or():
        node = parse_and()
        while peek() == ("op", "||"):
            take()
            node = ("or", node, parse_and())
        return node

    def parse_and():
        node = parse_cmp()
        while peek() == ("op", "&&"):
            take()
            node = ("and", node, parse_cmp())
        return node

    def parse_cmp():
        left = parse_atom()
        kind, val = peek()
        if kind == "op" and val in ("==", "!=", "=~", "!~"):
            take()
            return ("cmp", val, left, parse_atom())
        return left

    def parse_atom():
        kind, val = take()
        if kind == "op" and val == "(":
            node = parse_or()
            if take() != ("op", ")"):
                raise Unmappable("missing )")
            return node
        if kind == "op" and val == "!":
            return ("not", parse_atom())
        if kind == "var":
            return ("var", val[1:])
        if kind == "str":
            return ("str", val[1:-1])
        if kind == "re":
            body, _, flags = val[1:].rpartition("/")
            return ("re", body, flags)
        if kind == "null":
            return ("null",)
        raise Unmappable("unexpected end of expression")

    node = parse_or()
    if idx[0] != len(tokens):
        raise Unmappable("unexpected text after the expression")
    return node


def _q(s):
    return "'" + s.replace("'", "''") + "'"


def simple_regex(pattern):
    """('eq'|'prefix'|'contains', [literals]) for plain regexes, else None."""
    p = pattern
    anchored_start = p.startswith("^")
    if anchored_start:
        p = p[1:]
    anchored_end = p.endswith("$") and not p.endswith("\\$")
    if anchored_end:
        p = p[:-1]
    prefix_any = p.endswith(".*")
    if prefix_any:
        p = p[:-2]
    group = re.fullmatch(r"\(([^()]+)\)", p)
    options = group.group(1).split("|") if group else [p]
    literals = []
    for option in options:
        if not re.fullmatch(r"(?:[A-Za-z0-9_-]|\\[./-])*", option):
            return None
        literals.append(re.sub(r"\\(.)", r"\1", option))
    if anchored_start and anchored_end and not prefix_any:
        return "eq", literals
    if anchored_start:
        return "prefix", literals
    if not anchored_end:
        return "contains", literals
    return None


class RuleContext:
    """Collects what a translation learned: trigger sources, notes and variables that need a person."""

    def __init__(self, known=None):
        self.known = known or {}      # user variables with literal values (folded at conversion time)
        self.sources = set()
        self.notes = []               # (status, text)
        self.repo_vars = []           # unknown variable names, mapped to `vars.NAME`

    def note(self, status, text):
        if (status, text) not in self.notes:
            self.notes.append((status, text))


def translate_if(text, ctx):
    """GitLab `rules:if` / `only:variables` -> GitHub `if` expression. Raises Unmappable."""
    return _tr(_parse(text), ctx, True)[0]


def _var_value(name, ctx):
    """('literal', text) for a known user variable, else None."""
    if name in ctx.known:
        return ctx.known[name]
    return None


def _ref_truthy(name, ctx, positive):
    if name == "CI_COMMIT_BRANCH":
        return "startsWith(github.ref, 'refs/heads/')"
    if name == "CI_COMMIT_TAG":
        return "startsWith(github.ref, 'refs/tags/')"
    if name in ("CI_MERGE_REQUEST_IID", "CI_MERGE_REQUEST_ID"):
        if positive:
            ctx.sources.add("pull_request")
        return "github.event_name == 'pull_request'"
    if name in ctx.known:
        return "true" if ctx.known[name] not in ("", "false", "0") else "false"
    if name in PREDEFINED and PREDEFINED[name].get("expr"):
        entry = PREDEFINED[name]
        if entry["status"] != MAPPED and entry.get("note"):
            ctx.note(entry["status"], f"${name}: {entry['note']}")
        return entry["expr"]
    if is_predefined_name(name):
        raise Unmappable(f"${name} has no GitHub equivalent")
    ctx.repo_vars.append(name)
    ctx.note(APPROXIMATED, f"${name} is read as the repository variable vars.{name}; define it in GitHub.")
    return f"vars.{name}"


def _cmp_str(name, op, value, ctx, positive):
    eq = op == "=="
    value_s = _q(value)
    if name in ctx.known:
        return "true" if (ctx.known[name] == value) == eq else "false"
    if name == "CI_COMMIT_BRANCH":
        base = f"github.ref == {_q('refs/heads/' + value)}"
    elif name == "CI_COMMIT_TAG":
        base = f"github.ref == {_q('refs/tags/' + value)}"
    elif name == "CI_COMMIT_REF_NAME":
        base = f"github.ref_name == {value_s}"
    elif name == "CI_PIPELINE_SOURCE":
        if value not in EVENT_FOR_SOURCE:
            raise Unmappable(f"pipeline source '{value}' has no GitHub event")
        event, source, note = EVENT_FOR_SOURCE[value]
        if eq and positive:
            ctx.sources.add(source)
        if note:
            ctx.note(APPROXIMATED, note)
        base = f"github.event_name == {_q(event)}"
    elif name in PREDEFINED and PREDEFINED[name].get("expr"):
        entry = PREDEFINED[name]
        if entry["status"] != MAPPED and entry.get("note"):
            ctx.note(entry["status"], f"${name}: {entry['note']}")
        base = f"{entry['expr']} == {value_s}"
    elif is_predefined_name(name):
        raise Unmappable(f"${name} has no GitHub equivalent")
    else:
        ctx.repo_vars.append(name)
        ctx.note(APPROXIMATED, f"${name} is read as the repository variable vars.{name}; define it in GitHub.")
        base = f"vars.{name} == {value_s}"
    if eq:
        return base
    return "!(" + base + ")" if " " in base else "!" + base


def _tr(node, ctx, positive):
    """Return (expression, precedence) with precedence 3 atom, 2 and, 1 or."""
    kind = node[0]
    if kind == "or":
        a, b = _tr(node[1], ctx, positive), _tr(node[2], ctx, positive)
        return f"{a[0]} || {b[0]}", 1
    if kind == "and":
        a, b = _tr(node[1], ctx, positive), _tr(node[2], ctx, positive)
        wrap = lambda t: f"({t[0]})" if t[1] < 2 else t[0]
        return f"{wrap(a)} && {wrap(b)}", 2
    if kind == "not":
        inner = _tr(node[1], ctx, not positive)
        return (f"!({inner[0]})" if inner[1] < 3 or " " in inner[0] else f"!{inner[0]}"), 3
    if kind == "var":
        return _ref_truthy(node[1], ctx, positive), 3
    if kind == "cmp":
        op, left, right = node[1], node[2], node[3]
        if left[0] == "str" and right[0] == "var":
            left, right = right, left
        if left[0] != "var":
            raise Unmappable("comparison without a variable")
        name = left[1]
        if right[0] == "null":
            if op not in ("==", "!="):
                raise Unmappable("null with a regex operator")
            truthy = _ref_truthy(name, ctx, False)
            return (f"!({truthy})" if op == "==" else truthy), 3
        if right[0] == "str":
            if op in ("==", "!="):
                return _cmp_str(name, op, right[1], ctx, positive), 3
            raise Unmappable("string used as a regex")
        if right[0] == "re":
            return _cmp_re(name, op, right, ctx), 3
        if right[0] == "var":
            return _cmp_vars(name, op, right[1], ctx), 3
        raise Unmappable("unsupported comparison")
    raise Unmappable("unsupported expression")


def _cmp_re(name, op, right, ctx):
    target = {"CI_COMMIT_BRANCH": "github.ref_name", "CI_COMMIT_TAG": "github.ref_name", "CI_COMMIT_REF_NAME": "github.ref_name",
              "CI_MERGE_REQUEST_SOURCE_BRANCH_NAME": "github.head_ref", "CI_MERGE_REQUEST_TARGET_BRANCH_NAME": "github.base_ref"}.get(name)
    if not target:
        raise Unmappable(f"regex on ${name}")
    if right[2]:
        raise Unmappable("regex flags")
    simple = simple_regex(right[1])
    if not simple:
        raise Unmappable(f"regex /{right[1]}/ is not a plain prefix, name or list of names")
    how, literals = simple
    parts = []
    for lit in literals:
        if how == "eq":
            parts.append(f"{target} == {_q(lit)}")
        elif how == "prefix":
            parts.append(f"startsWith({target}, {_q(lit)})")
        else:
            parts.append(f"contains({target}, {_q(lit)})")
    guard = {"CI_COMMIT_BRANCH": "startsWith(github.ref, 'refs/heads/')", "CI_COMMIT_TAG": "startsWith(github.ref, 'refs/tags/')"}.get(name)
    expr = " || ".join(parts)
    if len(parts) > 1 or guard:
        expr = f"({expr})" if len(parts) > 1 else expr
    if guard:
        expr = f"{guard} && {expr}"
    if how == "contains":
        ctx.note(APPROXIMATED, f"Unanchored regex /{right[1]}/ became a substring test.")
    if op == "!~":
        return f"!({expr})"
    return f"({expr})" if " && " in expr else expr


def _cmp_vars(name, op, other, ctx):
    eq = op == "=="
    if op not in ("==", "!="):
        raise Unmappable("regex against a variable")
    pair = {name, other}
    if "CI_DEFAULT_BRANCH" in pair and pair & {"CI_COMMIT_BRANCH", "CI_COMMIT_REF_NAME"}:
        branch = (pair - {"CI_DEFAULT_BRANCH"}).pop() if len(pair) == 2 else "CI_COMMIT_REF_NAME"
        base = ("github.ref == format('refs/heads/{0}', github.event.repository.default_branch)" if branch == "CI_COMMIT_BRANCH"
                else "github.ref_name == github.event.repository.default_branch")
        return base if eq else f"!({base})"
    raise Unmappable(f"${name} compared with ${other}")
