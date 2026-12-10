"""GitLab CI -> GitHub Actions: the deterministic converter. See ../bundles/migrate-ci/README.md for the mapping table."""
import json
import re
from pathlib import Path

import yaml

from . import expr as X
from .emit import Commented, Note, dump_workflow, render_markdown
from .expr import RuleContext, Unmappable
from .loader import MigrationError, Reference, deep_merge, load_pipeline
from .report import APPROXIMATED, MAPPED, UNMAPPED, Report

# Commit SHAs that already appear in this repo's workflows (see .github/workflows). Others get a tag and a "pin" comment.
PINNED = {
    "actions/checkout": ("11d5960a326750d5838078e36cf38b85af677262", "v4"),
    "actions/upload-artifact": ("ea165f8d65b6e75b540449e92b4886f43607fa02", "v4"),
    "actions/download-artifact": ("d3f86a106a0bac45b974a628896c90dbdf5c8093", "v4"),
}
UNPINNED_TAG = {"actions/cache": "v4", "actions/cache/restore": "v4", "actions/cache/save": "v4"}
PIN_COMMENT = "pin: replace with commit SHA"

RESERVED = {"stages", "variables", "default", "workflow", "image", "services", "before_script", "after_script", "cache",
            "include", "spec", "retry", "timeout", "interruptible", "tags", "artifacts"}
INHERITED = ("image", "services", "before_script", "after_script", "cache", "artifacts", "retry", "timeout", "tags",
             "interruptible", "id_tokens")
JOB_KEYS = {"script", "before_script", "after_script", "image", "services", "variables", "rules", "only", "except", "when",
            "allow_failure", "cache", "artifacts", "parallel", "retry", "timeout", "tags", "environment", "extends", "stage",
            "needs", "dependencies", "resource_group", "trigger", "id_tokens", "interruptible", "coverage", "inherit",
            "release", "secrets", "start_in", "run", "hooks"}
SHELL_NAMES = {"HOME", "PATH", "PWD", "USER", "SHELL", "HOSTNAME", "LANG", "TERM", "TMPDIR", "OLDPWD", "IFS", "UID", "EUID",
               "PPID", "RANDOM", "SECONDS", "LINENO", "BASH", "SHLVL", "CI", "DEBIAN_FRONTEND", "PIPESTATUS", "LOGNAME"}
VAR_RE = re.compile(r"\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)[^}]*\}|\$([A-Za-z_][A-Za-z0-9_]*)")


def is_runner_var(name):
    return name.startswith(("FF_", "RUNNER_", "GIT_", "TRANSFER_", "CACHE_", "ARTIFACT_", "CI_DEBUG")) \
        and name not in ("GIT_STRATEGY", "GIT_DEPTH", "GIT_SUBMODULE_STRATEGY")


class _Ref(str):
    """A `!reference` found inside a job; kept as text so scripts can fail loudly."""


SHELL_REF = re.compile(r"\$\{?[A-Za-z_]")


def needs_shell(value):
    """True when an env value still holds a `$NAME` reference outside `${{ }}`: GitHub does not expand those in `env:`."""
    return bool(SHELL_REF.search(re.sub(r"\$\{\{.*?\}\}", "", str(value))))


def shell_quote(value):
    """Double-quote a value for the shell, keeping `$VAR` expansion (and `${{ }}`, which GitHub fills in before the shell runs)."""
    return '"' + str(value).replace("\\", "\\\\").replace('"', '\\"').replace("`", "\\`") + '"'


def listify(value):
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def esc(text):
    """GitHub would evaluate `${{` in YAML values and scripts; GitLab text never means that."""
    return str(text).replace("${{", "${{ '${{' }}")


def slug(name, used):
    base = re.sub(r"[^A-Za-z0-9_-]+", "_", name).strip("_-") or "job"
    if base[0].isdigit() or base[0] == "-":
        base = "job_" + base
    candidate, n = base, 2
    while candidate in used:
        candidate = f"{base}_{n}"
        n += 1
    return candidate


def names_in(text):
    found = []
    for m in VAR_RE.finditer(str(text)):
        name = m.group(1) or m.group(2)
        if name and name not in found:
            found.append(name)
    return found


class Conversion:
    def __init__(self, files, report, markdown):
        self.files, self.report, self.markdown = files, report, markdown

    @property
    def pr_body(self):
        return self.report["pr_body"]


class Converter:
    def __init__(self, data, report, templates=None, workflow_file=".github/workflows/ci.yml"):
        self.data, self.rep, self.templates = data, report, templates
        self.workflow_file = workflow_file
        self.defaults = data.get("default") if isinstance(data.get("default"), dict) else {}
        self.cur_items = set()
        self.seen = {}
        self.sources = set()
        self.dispatch_inputs = {}
        self.unresolved = []
        self.global_literals = {}

    # ---- recording --------------------------------------------------------
    def rec(self, scope, construct, status, source="", note="", question="", target=""):
        key = (scope, construct, str(source)[:200], note)
        if key not in self.seen:
            self.seen[key] = self.rep.add(scope, construct, status, source, note, question, target)
        self.cur_items.add(self.seen[key])
        return self.seen[key]

    # ---- top level -----------------------------------------------------------
    def split_top(self):
        jobs, hidden = {}, {}
        for key, value in self.data.items():
            if key in RESERVED:
                continue
            if not isinstance(value, dict):
                self.rec("global", f"top-level key '{key}'", UNMAPPED, str(value)[:80],
                         question=f"Top-level key '{key}' is not a job or a known keyword. What is it for?")
                continue
            (hidden if str(key).startswith(".") else jobs)[str(key)] = value
        return jobs, hidden

    def stages(self, jobs):
        declared = self.data.get("stages")
        stages = [str(s) for s in declared] if isinstance(declared, list) else ["build", "test", "deploy"]
        if declared is None and any(str(j.get("stage")) not in stages for j in jobs.values() if "stage" in j):
            pass
        self.rec("global", "stages", MAPPED, ", ".join(stages),
                 "Stage order becomes `needs` between jobs (a job waits for every job of the previous stage with jobs)."
                 if declared is not None else "No `stages:` list; GitLab's default (build, test, deploy) was used.")
        return [".pre"] + stages + [".post"]

    def resolve(self, name, stack=()):
        raw = self.data[name]
        parents = listify(raw.get("extends"))
        merged = {}
        for parent in parents:
            if parent in stack or parent == name:
                self.rec(f"job:{name}", "extends", UNMAPPED, str(parent), question=f"extends '{parent}' is circular.")
                continue
            if not isinstance(self.data.get(parent), dict):
                self.rec(f"job:{name}", "extends", UNMAPPED, str(parent),
                         question=f"extends '{parent}' does not exist in the files that were read. Where is it defined?")
                continue
            merged = deep_merge(merged, self.resolve(parent, stack + (name,)))
        own = {k: v for k, v in raw.items() if k != "extends"}
        if parents:
            self.rec(f"job:{name}", "extends", MAPPED, ", ".join(map(str, parents)), "Parent settings merged into the job.")
        return deep_merge(merged, own)

    def scrub_refs(self, node, scope, path="job"):
        """Replace `!reference` tags by markers and record each as unmapped."""
        if isinstance(node, Reference):
            text = "!reference [" + ", ".join(map(str, node)) + "]"
            self.rec(scope, "!reference", UNMAPPED, text,
                     question=f"{text} is not resolved automatically. Which lines should it expand to? "
                              "The script contains a failing placeholder until you decide.")
            return _Ref(text)
        if isinstance(node, dict):
            return {k: self.scrub_refs(v, scope) for k, v in node.items()}
        if isinstance(node, list):
            return [self.scrub_refs(v, scope) for v in node]
        return node

    # ---- values ----------------------------------------------------------------
    def norm_vars(self, raw):
        out = {}
        for name, value in (raw or {}).items():
            spec = {"value": None, "expand": True, "description": ""}
            if isinstance(value, dict):
                spec["value"] = None if value.get("value") is None else self.sval(value["value"])
                spec["expand"] = value.get("expand", True) is not False
                spec["description"] = str(value.get("description", ""))
                spec["options"] = value.get("options")
            elif value is not None:
                spec["value"] = self.sval(value)
            out[str(name)] = spec
        return out

    @staticmethod
    def sval(v):
        if v is True:
            return "true"
        if v is False:
            return "false"
        return str(v)

    def expand(self, text, scope, known, ctx_note="", secrets=None, shell=False):
        """Translate `$VAR` references inside a value that GitHub evaluates (env value, image, key, url)."""
        text = esc(text)

        def sub(m):
            if m.group(0) == "$$":
                return "$"
            name = m.group(1) or m.group(2)
            whole = m.group(0)
            if name in known and known[name] is not None and "$" not in known[name]:
                return known[name]
            if name in known and known[name] and name not in X.PREDEFINED:
                return self.expand(known[name], scope, {k: v for k, v in known.items() if k != name}, ctx_note, secrets)
            entry = X.PREDEFINED.get(name)
            if entry:
                self.rec(scope, f"variable ${name}", entry["status"], whole, entry.get("note", ""))
                if entry.get("literal"):
                    return entry["literal"]
                if entry.get("expr"):
                    return "${{ " + entry["expr"] + " }}"
                if shell:
                    return whole
                self.rec(scope, f"variable ${name} in a value", APPROXIMATED, whole,
                         "GitHub does not expand it inside this value; it was left as written.",
                         question=f"${name} sits inside a value GitHub does not expand. Compute the value in the script instead.")
                return whole
            if name in X.BUILTIN_SAME:
                return whole
            if X.is_predefined_name(name):
                self.rec(scope, f"variable ${name}", UNMAPPED, whole,
                         question=f"GitLab's predefined variable ${name} has no GitHub equivalent in the converter's table. "
                                  "What should it be?")
                return whole
            if X.looks_secret(name, None):
                self.secret_ref(scope, name, secrets)
                return "${{ secrets." + name + " }}"
            if shell:
                return whole
            self.rec(scope, f"variable ${name}", APPROXIMATED, whole,
                     f"{ctx_note or 'GitHub does not expand variables inside this value'}; ${name} was left as written.",
                     question=f"${name} is used in a value GitHub does not expand. Which literal value or `vars.{name}` should it use?")
            return whole
        return VAR_RE.sub(sub, text)

    def secret_ref(self, scope, name, secrets, defined=False):
        if secrets is not None:
            secrets.add(name)
        self.rec(scope, f"variable {name} (secret)", APPROXIMATED, name,
                 "Looks like a credential; the value was not copied. The workflow reads secrets." + name + ".",
                 question=f"Create the secret {name} in GitHub (repository or environment). "
                          + ("Its value was written in the GitLab file: treat it as exposed and rotate it." if defined
                             else "In GitLab it is a project/group CI/CD variable; copy its value there."))

    # ---- one job ------------------------------------------------------------------
    def convert_all(self):
        jobs, hidden = self.split_top()
        if not jobs:
            raise MigrationError("no jobs found in the GitLab pipeline files")
        stages = self.stages(jobs)
        for name in hidden:
            self.cur_items = set()
            self.rec(f"job:{name}", "hidden job", MAPPED, name, "Hidden jobs (names starting with '.') are templates and are not emitted.")
            self.rep.jobs.append({"name": name, "id": "", "stage": "", "emitted": False, "status": MAPPED,
                                  "items": sorted(self.cur_items), "hash": ""})
        self.global_pass()
        resolved = {}
        for name in jobs:
            self.cur_items = set()
            resolved[name] = self.scrub_refs(self.resolve(name), f"job:{name}")
        ids = {}
        for name in jobs:
            ids[name] = slug(name, set(ids.values()))
        by_stage = {}
        for name, job in resolved.items():
            stage = str(job.get("stage", "test"))
            if stage not in stages:
                self.rec(f"job:{name}", "stage", UNMAPPED, stage, question=f"Stage '{stage}' is not in `stages:`. Which stage is it?")
                stage = "test"
            by_stage.setdefault(stage, []).append(name)
        order = [n for s in stages for n in by_stage.get(s, [])]
        info = {}
        for name in order:
            self.cur_items = set()
            info[name] = self.prepare_job(name, resolved[name], ids, by_stage, stages, resolved)
            info[name]["items"] = self.cur_items
        built = {}
        for name in order:
            self.cur_items = info[name]["items"]
            built[name] = self.build_job(name, resolved[name], info[name], ids, by_stage, stages, resolved, info)
        return order, ids, built, info, stages

    def global_pass(self):
        self.cur_items = set()
        if "workflow" in self.data:
            self.rec("global", "workflow:", UNMAPPED, json.dumps(self.data["workflow"], default=str)[:150],
                     question="`workflow:` (rules/name/auto_cancel) decides whether a pipeline runs at all. Which push, pull "
                              "request or schedule events should start this workflow? Add them under `on:`.")
        for key in ("spec",):
            if key in self.data:
                self.rec("global", key, UNMAPPED, "", question=f"`{key}:` has no GitHub equivalent. What should replace it?")
        for key in ("retry", "timeout", "interruptible", "tags"):
            if key in self.data and key not in self.defaults:
                self.defaults[key] = self.data[key]
        gvars = self.norm_vars(self.data.get("variables"))
        self.global_vars = gvars
        self.global_literals = {n: v["value"] for n, v in gvars.items() if v["value"] is not None and "$" not in v["value"]}
        for n, v in gvars.items():
            if v["value"] is None and not (X.looks_secret(n, None) or X.looks_file_var(n)):
                self.rec("global", f"variable {n} (prompted)", UNMAPPED, n,
                         question=f"{n} has no value in the file (GitLab asks for it when a pipeline is run by hand). Add a "
                                  "`workflow_dispatch` input or set a default.")
        self.global_env, self.global_derived = {}, {}
        for n, v in gvars.items():
            if n in ("GIT_STRATEGY", "GIT_DEPTH", "GIT_SUBMODULE_STRATEGY") or is_runner_var(n):
                continue
            if v["value"] is None or X.looks_secret(n, v["value"]):
                continue   # secrets are given to the jobs that use them
            if not v["expand"]:
                self.global_env[n] = esc(v["value"])
                continue
            res = self.expand(v["value"], "global", {k: x for k, x in self.global_literals.items() if k != n},
                              "", None, shell=True)
            if needs_shell(res):
                self.global_derived[n] = res
                self.rec("global", f"variable {n} (derived)", APPROXIMATED, f"{n}=...",
                         "The value refers to other variables that need the shell (GitHub does not expand `$NAME` in `env:`), "
                         "so each job that uses it sets it in a 'Set derived variables' step through $GITHUB_ENV.")
            else:
                self.global_env[n] = res
        self.cur_items = set()

    def prepare_job(self, name, job, ids, by_stage, stages, resolved):
        scope = f"job:{name}"
        eff = {}
        for key in INHERITED:
            if key in job:
                eff[key] = job[key]
            elif key in self.defaults:
                eff[key] = self.defaults[key]
            elif key in self.data and key not in RESERVED - set(INHERITED):
                eff[key] = self.data[key]
            elif key in ("image", "services", "before_script", "after_script", "cache") and key in self.data:
                eff[key] = self.data[key]
        eff = self.scrub_refs(eff, scope)
        for key in job:
            if key not in JOB_KEYS:
                self.rec(scope, f"keyword '{key}'", UNMAPPED, str(job[key])[:100],
                         question=f"Job keyword '{key}' is not known to the converter. What should it become?")
        # variables
        jvars = self.norm_vars(job.get("variables"))
        allvars = dict(self.global_vars)
        allvars.update(jvars)
        known = {n: v["value"] for n, v in allvars.items() if v["value"] is not None}
        # when / rules
        cond, sources, when, allow_failure, notes = self.rules(name, job, scope, known)
        return {"eff": eff, "jvars": jvars, "allvars": allvars, "known": known, "cond": cond, "sources": sources,
                "when": when, "allow_failure": allow_failure}

    # ---- rules / only / when ------------------------------------------------------------
    def rules(self, name, job, scope, known):
        ctx = RuleContext({k: v for k, v in known.items() if v is not None and "$" not in v})
        cond, when = None, job.get("when", "on_success")
        allow = job.get("allow_failure")
        if when == "never":
            self.rec(scope, "when: never", APPROXIMATED, "never", "Job is disabled with `if: false`.")
            return "false", set(), "on_success", allow, []
        if "rules" in job and ("only" in job or "except" in job):
            self.rec(scope, "only/except with rules", UNMAPPED, "", question="GitLab rejects `only`/`except` together with `rules`; which one is meant?")
        if "rules" in job:
            cond, when, allow = self.rules_to_cond(job["rules"], scope, ctx, when, allow)
        elif "only" in job or "except" in job:
            cond = self.only_except(job.get("only"), job.get("except"), scope, ctx)
        for status, text in ctx.notes:
            self.rec(scope, "rule condition", status, "", text)
        for var in dict.fromkeys(ctx.repo_vars):
            self.rec(scope, f"rule variable ${var}", APPROXIMATED, var, f"Read as the repository variable vars.{var}.",
                     question=f"Define the GitHub repository variable {var} (it is not set in the pipeline file).")
        if "schedule" in ctx.sources:
            self.rec(scope, "pipeline source: schedule", UNMAPPED, "schedule",
                     question="Which cron schedule should start this job? GitLab keeps schedules in its UI. Add it under `on.schedule`.")
        return cond, ctx.sources, when, allow, ctx.notes

    def only_except(self, only, exc, scope, ctx):
        def side(value, label):
            parts = []
            refs = value.get("refs") if isinstance(value, dict) else value
            if isinstance(value, dict):
                for extra in ("variables", "changes", "kubernetes"):
                    if extra in value:
                        self.rec(scope, f"{label}:{extra}", APPROXIMATED, str(value[extra])[:100],
                                 f"`{label}:{extra}` was ignored, so the job runs in more cases than in GitLab.",
                                 question=f"`{label}:{extra}` was not translated. Is the job meant to be limited by it?")
            for ref in listify(refs):
                ref = str(ref)
                kw = {"branches": "startsWith(github.ref, 'refs/heads/')", "tags": "startsWith(github.ref, 'refs/tags/')",
                      "merge_requests": "github.event_name == 'pull_request'", "pushes": "github.event_name == 'push'",
                      "schedules": "github.event_name == 'schedule'", "web": "github.event_name == 'workflow_dispatch'",
                      "api": "github.event_name == 'workflow_dispatch'", "triggers": "github.event_name == 'workflow_dispatch'",
                      "external_pull_requests": "github.event_name == 'pull_request'"}.get(ref)
                src = {"merge_requests": "pull_request", "external_pull_requests": "pull_request", "schedules": "schedule",
                       "web": "workflow_dispatch", "api": "workflow_dispatch", "triggers": "workflow_dispatch",
                       "pushes": "push"}.get(ref)
                if kw:
                    parts.append(kw)
                    if label == "only":
                        ctx.sources.add(src or "push")
                    continue
                m = re.fullmatch(r"/(.*)/([a-z]*)", ref)
                simple = X.simple_regex(m.group(1)) if m and not m.group(2) else None
                if m and simple:
                    how, lits = simple
                    fn = {"eq": "{t} == '{l}'", "prefix": "startsWith({t}, '{l}')", "contains": "contains({t}, '{l}')"}[how]
                    parts += [fn.format(t="github.ref_name", l=l.replace("'", "''")) for l in lits]
                elif m:
                    self.rec(scope, f"{label}: regex", UNMAPPED, ref,
                             question=f"`{label}` pattern {ref} is too complex to translate. Which branches or tags is it for?")
                    raise Unmappable("regex")
                else:
                    parts.append(f"github.ref_name == '{ref}'")
                if label == "only" and (m and simple or not m):
                    ctx.sources.add("push")
            return parts
        try:
            result = None
            if only is not None:
                p = side(only, "only")
                result = " || ".join(p) if p else None
                if result and len(p) > 1:
                    result = f"({result})"
            if exc is not None:
                p = side(exc, "except")
                if p:
                    neg = f"!({' || '.join(p)})"
                    result = f"{result} && {neg}" if result else neg
            kind = "only/except"
            self.rec(scope, kind, MAPPED if "pull_request" not in ctx.sources else MAPPED, f"only={only} except={exc}",
                     "Translated to a job `if` and workflow triggers.")
            return result
        except Unmappable:
            return "false"

    def rules_to_cond(self, rules, scope, ctx, when, allow):
        rules = [r for r in listify(rules) if isinstance(r, dict)]
        run_conds, earlier, whens, manual = [], [], set(), False
        failed = False
        for idx, rule in enumerate(rules):
            rwhen = rule.get("when", "on_success")
            for extra in ("changes", "exists"):
                if extra in rule:
                    self.rec(scope, f"rules:{extra}", APPROXIMATED, str(rule[extra])[:100],
                             f"`rules:{extra}` was ignored; the job runs whenever the rest of the rule matches.",
                             question=f"`rules:{extra}` was not translated. Use a `paths` filter or a paths-filter step if the job "
                                      "must be skipped when those files are untouched.")
            if "variables" in rule:
                self.rec(scope, "rules:variables", UNMAPPED, str(rule["variables"])[:100],
                         question="`rules:variables` sets variables only when the rule matches. Which jobs/steps need them?")
            if "allow_failure" in rule and allow is None:
                allow = bool(rule["allow_failure"])
                self.rec(scope, "rules:allow_failure", APPROXIMATED, str(rule["allow_failure"]), "Applied to the whole job.")
            if "if" in rule:
                sub = RuleContext(ctx.known)
                try:
                    one = X.translate_if(str(rule["if"]), sub)
                    positive = rwhen != "never"
                    if positive:
                        ctx.sources.update(sub.sources or {"push"})
                    ctx.notes += [n for n in sub.notes if n not in ctx.notes]
                    ctx.repo_vars += sub.repo_vars
                    cur = f"({one})" if " || " in one or " && " in one else one
                except Unmappable as exc:
                    self.rec(scope, "rules:if", UNMAPPED, str(rule["if"]), f"Not translated: {exc}.",
                             question=f"`rules:if: {rule['if']}` could not be translated ({exc}). The job is disabled "
                                      "(`if: false`) until you write the GitHub condition.")
                    failed = True
                    cur = "false"
            else:
                cur = "true"
                if rwhen != "never":
                    ctx.sources.add("push")
            if rwhen == "never":
                earlier.append(cur)
                continue
            guards = "".join(f" && !{e}" if e.startswith("(") or " " not in e else f" && !({e})" for e in earlier)
            piece = cur if cur != "true" else None
            if guards:
                piece = f"{cur}{guards}" if cur != "true" else guards[4:]
            run_conds.append(piece if piece else "true")
            whens.add(rwhen)
            if rwhen != "on_success":
                manual = manual or rwhen == "manual"
            if cur != "true":
                earlier.append(cur)
            else:
                earlier.append("true")
        if not run_conds:
            self.rec(scope, "rules (no rule runs the job)", APPROXIMATED, "", "Every rule is `when: never`; the job is disabled.")
            return "false", when, allow
        if any(c == "true" for c in run_conds):
            cond = None
        elif len(run_conds) == 1:
            cond = run_conds[0]
        else:
            cond = " || ".join(f"({c})" if " && " in c else c for c in run_conds)
        whens.discard("on_success")
        if whens:
            pick = "manual" if "manual" in whens else sorted(whens)[0]
            if when == "on_success":
                when = pick
            if len(whens) > 1 or (when != pick):
                self.rec(scope, "rules:when", APPROXIMATED, ", ".join(sorted(whens)),
                         f"Different `when` values per rule; `{when}` is applied to the whole job.")
        self.rec(scope, "rules", APPROXIMATED if failed else MAPPED, f"{len(rules)} rule(s)",
                 "Rules were combined in order into one job `if` (first matching rule wins) and the workflow triggers."
                 if not failed else "Some rules could not be translated; see the questions.")
        return cond, when, allow

    # ---- build job ---------------------------------------------------------------------
    def build_job(self, name, job, inf, ids, by_stage, stages, resolved, info):
        scope = f"job:{name}"
        gid = ids[name]
        eff, allvars, known = inf["eff"], inf["allvars"], inf["known"]
        out = {}
        if gid != name:
            out["name"] = name
        stage = str(job.get("stage", "test"))
        if stage not in stages:
            stage = "test"
        # trigger jobs are not translatable
        if "trigger" in job:
            self.rec(scope, "trigger (child/downstream pipeline)", UNMAPPED, json.dumps(job["trigger"], default=str)[:120],
                     question="This job starts a child or downstream pipeline. Should it become a reusable workflow "
                              "(`uses: ./.github/workflows/<child>.yml`), a `workflow_dispatch` call to another repo "
                              "(needs a token), or be dropped? The job is emitted disabled (`if: false`).")
            out.update({"needs": self.deps(name, job, ids, by_stage, stages, resolved, info)[0] or None,
                        "if": False, "runs-on": "ubuntu-latest",
                        "steps": [{"run": "echo \"UNMAPPED: trigger job '" + name.replace('"', "'") + "' is not migrated\" && exit 1"}]})
            out = {k: v for k, v in out.items() if v is not None}
            inf["manual"] = False
            return out
        needs, downloads = self.deps(name, job, ids, by_stage, stages, resolved, info)
        # when
        when, manual_input = inf["when"], None
        permissions = {}
        env, secrets = {}, set()
        cond_parts = []
        status_fn = None
        manual = False
        if when == "manual":
            manual = True
        elif when == "on_failure":
            status_fn = "failure()"
            self.rec(scope, "when: on_failure", MAPPED, when, "`if: failure()` (runs when a needed job failed).")
        elif when == "always":
            status_fn = "always()"
            self.rec(scope, "when: always", MAPPED, when, "`if: always()`.")
        elif when == "delayed":
            self.rec(scope, "when: delayed", APPROXIMATED, str(job.get("start_in", "")),
                     "`start_in` has no equivalent; the job starts as soon as its needs finish.",
                     question="Should the delay be reproduced (for example with a `sleep` step or a scheduled workflow)?")
        elif when not in ("on_success",):
            self.rec(scope, f"when: {when}", UNMAPPED, str(when), question=f"`when: {when}` is not known. What should it be?")
        if inf["cond"] is not None:
            cond_parts.append(inf["cond"])
        env_spec = job.get("environment")
        env_name = None
        if env_spec is not None:
            out_env = self.environment(scope, env_spec, known)
            env_name = out_env.get("name") if isinstance(out_env, dict) else out_env
        else:
            out_env = None
        if manual:
            # A manual job never starts by itself: it runs only from "Run workflow" with its checkbox ticked, with or without an environment.
            inf["manual_env"] = out_env is not None
            inp = f"run_{gid}"
            self.dispatch_inputs[inp] = {"description": f"Run the manual job '{name}'", "type": "boolean", "default": False}
            self.sources.add("workflow_dispatch")
            cond_parts.append(f"github.event_name == 'workflow_dispatch' && inputs.{inp}")
            if out_env is not None:
                self.rec(scope, "when: manual", APPROXIMATED, "manual",
                         f"Runs only from 'Run workflow' with the checkbox `{inp}` ticked; it then also waits for approval through the GitHub environment '{env_name}'.",
                         question=f"Add required reviewers to the environment '{env_name}' (Settings, Environments) so the job waits for approval.")
            else:
                self.rec(scope, "when: manual", APPROXIMATED, "manual",
                         f"Runs only from 'Run workflow' with the checkbox `{inp}` ticked (a manual job in GitLab is started by a click).")
        elif not cond_parts and when in ("on_success", "delayed") and not inf["sources"]:
            cond_parts.append(None)   # placeholder: pull request guard, decided when `on:` is known
        out_if_parts = [status_fn] if status_fn else []
        for c in cond_parts:
            if c is not None:
                out_if_parts.append(f"({c})" if (" || " in c and (status_fn or len(cond_parts) > 1)) else c)
        inf["guard"] = None in cond_parts
        inf["if_parts"] = out_if_parts
        # runner
        tags = [str(t) for t in listify(eff.get("tags"))]
        if tags:
            out["runs-on"] = ["self-hosted"] + tags
            self.rec(scope if "tags" in job else "global", "tags", APPROXIMATED, ", ".join(tags),
                     "Runner tags became `runs-on` labels together with `self-hosted`.",
                     question=f"Which GitHub runner label replaces the GitLab runner tags [{', '.join(tags)}]? "
                              "Use `ubuntu-latest` if the tags only meant 'a docker runner'.")
        else:
            out["runs-on"] = "ubuntu-latest"
            self.rec("global", "runner", MAPPED, "no tags", "Jobs run on GitHub-hosted `ubuntu-latest`.")
        # image / services
        image = eff.get("image")
        container = self.container(scope if "image" in job else "global", image, known)
        if container:
            out["container"] = container
        services = self.services(scope if "services" in job else "global", eff.get("services"), known, bool(container))
        if services:
            out["services"] = services
        # timeout, retry, failure
        if eff.get("timeout") is not None:
            minutes = X.parse_minutes(eff["timeout"])
            owner = scope if "timeout" in job else "global"
            if minutes:
                out["timeout-minutes"] = minutes
                self.rec(owner, "timeout", MAPPED, str(eff["timeout"]), f"`timeout-minutes: {minutes}`.")
            else:
                self.rec(owner, "timeout", UNMAPPED, str(eff["timeout"]), question=f"Could not read the timeout '{eff['timeout']}'. How many minutes?")
        if eff.get("retry") is not None:
            self.rec(scope if "retry" in job else "global", "retry", UNMAPPED, str(eff["retry"]),
                     question="GitHub Actions has no automatic job retry. Use a retry step (for a flaky command), re-run failed jobs "
                              "by hand, or accept no retry?")
        allow = inf["allow_failure"]
        if allow:
            out["continue-on-error"] = True
            note = "`continue-on-error: true`."
            if isinstance(allow, dict):
                note = "`continue-on-error: true`; the `exit_codes` list was not kept, so every failure is tolerated."
            self.rec(scope, "allow_failure", MAPPED if allow is True else APPROXIMATED, str(allow), note,
                     question="" if allow is True else "Only some exit codes were allowed in GitLab. Should other failures still fail the job?")
        if "interruptible" in eff and eff["interruptible"]:
            self.rec(scope if "interruptible" in job else "global", "interruptible", UNMAPPED, "true",
                     question="GitLab cancels interruptible jobs when a newer pipeline starts. Add a workflow `concurrency` group "
                              "with `cancel-in-progress: true` if that is wanted.")
        for key, why in (("coverage", "Coverage regex parsing"), ("release", "Release creation"), ("secrets", "Vault secrets"),
                         ("inherit", "Inheritance control"), ("hooks", "Job hooks"), ("run", "Run steps")):
            if key in job:
                self.rec(scope, key, UNMAPPED, str(job[key])[:100],
                         question=f"`{key}` ({why}) has no automatic mapping. How should it work in GitHub Actions?")
        if "start_in" in job and when != "delayed":
            self.rec(scope, "start_in", UNMAPPED, str(job["start_in"]), question="`start_in` has no equivalent. Is the delay needed?")
        if out_env is not None:
            out["environment"] = out_env
        if job.get("resource_group"):
            group = self.expand(job["resource_group"], scope, known, "Not available in `concurrency`")
            out["concurrency"] = {"group": group, "cancel-in-progress": False}
            self.rec(scope, "resource_group", MAPPED, str(job["resource_group"]), "`concurrency` with `cancel-in-progress: false`.")
        if eff.get("id_tokens"):
            permissions["id-token"] = "write"
            self.rec(scope if "id_tokens" in job else "global", "id_tokens", APPROXIMATED, ", ".join(map(str, eff["id_tokens"])),
                     "`permissions: id-token: write`; audiences must be set in the cloud trust policy or the action that uses the token.",
                     question="Configure the cloud provider to trust GitHub's OIDC issuer and check the audience.")
        # matrix
        strategy = self.parallel(scope, job.get("parallel"), env)
        if strategy:
            out["strategy"] = strategy
        # variables -> env, git settings
        checkout = {"persist-credentials": False}
        skip_checkout = False
        env_steps = []
        texts = []
        scripts = self.script_text(eff, job, scope, texts)
        used = []
        for t in scripts["texts"] + texts:
            for n in names_in(t):
                if n not in used:
                    used.append(n)
        derived = {}
        need = set(used)
        grew = True
        while grew:                      # global derived variables the job uses, directly or through each other
            grew = False
            for gname, gval in self.global_derived.items():
                if gname in need and gname not in inf["jvars"] and gname not in derived:
                    derived[gname] = gval
                    for ref in names_in(gval):
                        if ref not in need:
                            need.add(ref)
                            grew = True
        for name_, spec in allvars.items():
            own = name_ in inf["jvars"]
            vscope = scope if own else "global"
            if name_ in ("GIT_STRATEGY", "GIT_DEPTH", "GIT_SUBMODULE_STRATEGY"):
                v = spec["value"]
                src = name_ + (f"={v}" if v else "")
                if name_ == "GIT_STRATEGY":
                    skip_checkout = skip_checkout or v == "none"
                    self.rec(vscope, "GIT_STRATEGY", MAPPED if v in ("none", "fetch", "clone") else APPROXIMATED, src,
                             "`none` skips the checkout step." if v == "none" else "The default checkout is used.")
                elif name_ == "GIT_DEPTH":
                    if v is not None and v.isdigit():
                        checkout["fetch-depth"] = int(v)
                        self.rec(vscope, "GIT_DEPTH", MAPPED, src, "`fetch-depth` on the checkout (0 means full history).")
                    else:
                        self.rec(vscope, "GIT_DEPTH", APPROXIMATED, src, "Not a number; the default depth of 1 is used.")
                else:
                    checkout["submodules"] = "recursive" if v == "recursive" else v == "normal"
                    self.rec(vscope, "GIT_SUBMODULE_STRATEGY", MAPPED, src, "`submodules` on the checkout.")
                continue
            if is_runner_var(name_):
                self.rec(vscope, f"variable {name_}", UNMAPPED, f"{name_}={spec['value']}",
                         question=f"{name_} configures the GitLab runner and has no GitHub equivalent. Is it still needed?")
                continue
            secretish = spec["value"] is None and (X.looks_secret(name_, None) or X.looks_file_var(name_)) \
                or spec["value"] is not None and X.looks_secret(name_, spec["value"]) and not re.search(r"\$\{?[A-Za-z_]", spec["value"])
            if own or (secretish and name_ in used):
                self.var_to_env(name_, spec, vscope, known, env, secrets, derived)
            elif not own:
                self.cur_items.update(i for key, i in self.seen.items() if key[0] == "global" and key[1] == f"variable {name_}")
        for value in derived.values():
            for ref in names_in(value):
                if ref not in used:
                    used.append(ref)
        # predefined and undefined variables used in the job's own text
        assigned_text = "\n".join(scripts["texts"])
        assigned = {m.group(1) for m in re.finditer(r"(?:^|[;&|\s({])(?:export\s+|local\s+|declare\s+(?:-\w+\s+)?)?([A-Za-z_][A-Za-z0-9_]*)=", assigned_text)}
        assigned |= {g for m in re.finditer(r"\bfor\s+([A-Za-z_]\w*)\s+in\b|\bread\s+(?:-\w+\s+)*([A-Za-z_]\w*)", assigned_text)
                     for g in m.groups() if g}
        matrix_keys = set(((strategy or {}).get("matrix") or {}).keys()) if strategy else set()
        for n in used:
            if n in env or n in allvars or n in matrix_keys:
                continue
            entry = X.PREDEFINED.get(n)
            if n in ("CI_NODE_INDEX", "CI_NODE_TOTAL") and strategy:
                continue
            if n == "CI_ENVIRONMENT_NAME" and env_name and "$" not in str(env_name) and "{{" not in str(env_name):
                env[n] = str(env_name)
                self.rec(scope, "variable $CI_ENVIRONMENT_NAME", MAPPED, n, "Set to the job's environment name.")
                continue
            if entry:
                self.rec(scope, f"variable ${n}", entry["status"], n, entry.get("note", ""))
                if entry.get("literal"):
                    env[n] = entry["literal"]
                elif entry.get("expr"):
                    env[n] = "${{ " + entry["expr"] + " }}"
                else:
                    env_steps.append(f'echo "{n}={entry["shell"]}" >> "$GITHUB_ENV"')
                if entry.get("perm"):
                    k, v = entry["perm"].split(": ")
                    permissions[k] = v
                    permissions.setdefault("contents", "read")
                continue
            if n in X.BUILTIN_SAME:
                continue
            if X.is_predefined_name(n):
                self.rec(scope, f"variable ${n}", UNMAPPED, n,
                         question=f"GitLab's predefined variable ${n} has no GitHub equivalent in the converter's table. What should it be?")
                continue
            if n.startswith(("GITHUB_", "RUNNER_")) or n in SHELL_NAMES or n in assigned:
                continue
            if X.looks_secret(n, None) or X.looks_file_var(n):
                env[n] = "${{ secrets." + n + " }}"
                self.secret_ref(scope, n, secrets)
                if X.looks_file_var(n):
                    self.rec(scope, f"variable {n} (file?)", APPROXIMATED, n,
                             "Names like this are often GitLab 'File' variables (the variable holds a path).",
                             question=f"If {n} is a GitLab File-type variable, write the secret to a file in a step and point {n} at it.")
            elif re.fullmatch(r"[A-Z][A-Z0-9_]{2,}", n):
                if n not in self.unresolved:
                    self.unresolved.append(n)
                self.rec(scope, f"variable ${n} (undefined)", UNMAPPED, n,
                         question=f"${n} is used but not defined in the pipeline files. If it is a GitLab project/group variable, "
                                  f"define it as a GitHub variable (`vars.{n}`) or secret and map it into `env`.")
        # steps
        steps = []
        if not skip_checkout:
            steps.append(self.uses_step("actions/checkout", "Checkout", checkout))
        for dl in downloads:
            step = self.uses_step("actions/download-artifact", f"Download artifacts from {dl['name']}", dl["with"])
            if status_fn:   # failure()/always() jobs run when the producer failed or was skipped: a missing artifact must not stop them
                step["continue-on-error"] = True
            steps.append(step)
        post_cache = []
        for step, post in self.cache_steps(scope, eff, "cache" in job, known, gid):
            (post_cache if post else steps).append(step)
        if env_steps:
            steps.append({"name": "Predefined variables", "run": "\n".join(env_steps) + "\n"})
        if derived:
            self.rec(scope, "derived variables", APPROXIMATED, ", ".join(derived),
                     "Set in a step through $GITHUB_ENV because their values need shell expansion.")
            steps.append({"name": "Set derived variables",
                          "run": "\n".join(f'echo {shell_quote(n + "=" + v)} >> "$GITHUB_ENV"' for n, v in derived.items()) + "\n"})
        if scripts["script"]:
            steps.append({"name": "Script", "run": "\n".join(scripts["script"]) + "\n"})
        elif "script" not in job and "trigger" not in job:
            self.rec(scope, "script", APPROXIMATED, "", "The job has no script (only settings inherited through extends).")
        if scripts["after"]:
            steps.append({"name": "After script", "if": "always()", "run": "\n".join(scripts["after"]) + "\n"})
        steps += post_cache
        steps += self.artifact_steps(scope, eff, job, gid, bool(strategy and "matrix" in strategy), known)
        out["steps"] = steps
        if env:
            out["env"] = env
        if permissions:
            permissions.setdefault("contents", "read")
            out["permissions"] = permissions
        inf["needs"] = needs
        if needs:
            out["needs"] = needs
        inf["status_fn"] = status_fn
        inf["download_from"] = [dl["name"] for dl in downloads]
        return out

    def var_to_env(self, name, spec, scope, known, env, secrets, derived):
        value = spec["value"]
        if value is None:
            if X.looks_secret(name, None) or X.looks_file_var(name):
                self.secret_ref(scope, name, secrets)
                env[name] = "${{ secrets." + name + " }}"
                return
            self.rec(scope, f"variable {name} (prompted)", UNMAPPED, name,
                     question=f"{name} has no value in the file (GitLab asks for it when a pipeline is run by hand). Add a "
                              f"`workflow_dispatch` input or set a default.")
            return
        if X.looks_secret(name, value) and not re.search(r"\$\{?[A-Za-z_]", value):
            self.secret_ref(scope, name, secrets, defined=True)
            env[name] = "${{ secrets." + name + " }}"
            return
        if not spec["expand"]:
            env[name] = esc(value)
            self.rec(scope, f"variable {name}", MAPPED, f"{name}=...", "`expand: false` kept as a literal value.")
            return
        result = self.expand(value, scope, {k: v for k, v in known.items() if k != name}, "", secrets, shell=True)
        if needs_shell(result):
            derived[name] = result
            self.rec(scope, f"variable {name} (derived)", APPROXIMATED, f"{name}=...",
                     "The value refers to other variables that need the shell (GitHub does not expand `$NAME` in `env:`), "
                     "so it is set in a 'Set derived variables' step through $GITHUB_ENV.")
        else:
            env[name] = result
            self.rec(scope, f"variable {name}", MAPPED, f"{name}=...", "Copied to `env`." if result == value else "Copied to `env` with references resolved.")

    def script_text(self, eff, job, scope, texts):
        def lines(value, key):
            out = []
            for item in listify(value):
                if isinstance(item, _Ref):
                    out.append(f"echo 'UNMAPPED: {str(item)} is not migrated' >&2; exit 1")
                elif isinstance(item, list):
                    out += [str(x) for x in item]
                elif item is not None:
                    out.append(str(item))
            return [esc(l) for l in out]
        before = lines(eff.get("before_script"), "before_script")
        script = lines(job.get("script"), "script")
        after = lines(eff.get("after_script"), "after_script")
        if "before_script" in eff:
            self.rec(scope if "before_script" in job else "global", "before_script", MAPPED, "before_script",
                     "Runs first in the same shell as `script` (one step).")
        if "script" in job:
            self.rec(scope, "script", MAPPED, f"{len(script)} line(s)", "One `run` step.")
        if "after_script" in eff:
            self.rec(scope if "after_script" in job else "global", "after_script", MAPPED, "after_script", "Step with `if: always()`.")
        text_src = before + script + after
        for key in ("image", "environment"):
            v = eff.get(key) if key in eff else job.get(key)
            if v is not None:
                texts.append(json.dumps(v, default=str))
        return {"script": before + script, "after": after, "texts": text_src}

    # ---- parts ----------------------------------------------------------------------------
    def uses_step(self, action, name, with_=None, comment=None):
        base = action.split("/")[0] + "/" + action.split("/")[1]
        if base in PINNED and action == base:
            sha, tag = PINNED[base]
            ref = Commented(f"{action}@{sha}", tag)
            self.rep.actions[f"{action}@{sha}"] = True
        else:
            tag = UNPINNED_TAG.get(action, "v1")
            ref = Commented(f"{action}@{tag}", PIN_COMMENT)
            self.rep.actions[f"{action}@{tag}"] = False
        step = {"name": name, "uses": ref}
        if with_:
            step["with"] = with_
        return step

    def environment(self, scope, spec, known):
        if isinstance(spec, str):
            spec = {"name": spec}
        name = self.expand(spec.get("name", ""), scope, known, "Not available in `environment`")
        env = {"name": name}
        if spec.get("url"):
            env["url"] = self.expand(spec["url"], scope, known, "Not available in `environment`")
        extra = [k for k in spec if k not in ("name", "url")]
        for k in extra:
            self.rec(scope, f"environment:{k}", UNMAPPED, f"{k}={spec[k]}",
                     question=f"`environment:{k}` has no automatic mapping (stop jobs, auto-stop, tiers, Kubernetes). How should it work?")
        self.rec(scope, "environment", MAPPED, str(spec.get("name")), "`environment` with name and url (create it in Settings, Environments).")
        return env if "url" in env else {"name": name} if extra or True else name

    def container(self, scope, image, known):
        if image is None:
            return None
        if isinstance(image, str):
            image = {"name": image}
        name = self.expand(image.get("name", ""), scope, known, "GitHub does not expand variables in `container.image`")
        extras = [k for k in image if k not in ("name",)]
        note = "`container.image`; the repository is checked out inside it."
        status = MAPPED
        if extras:
            status = APPROXIMATED
            note = f"Kept the image; {', '.join(extras)} ignored (GitHub starts container jobs with its own entrypoint)."
        self.rec(scope, "image", status, str(image.get("name")), note)
        return {"image": name}

    def services(self, scope, services, known, has_container):
        if not services:
            return None
        out = {}
        for svc in listify(services):
            if isinstance(svc, str):
                svc = {"name": svc}
            image = self.expand(svc.get("name", ""), scope, known, "GitHub does not expand variables in `services`")
            key = svc.get("alias") or re.sub(r"[^A-Za-z0-9_]+", "_", image.split("/")[-1].split(":")[0]).strip("_") or "service"
            entry = {"image": image}
            if svc.get("variables"):
                entry["env"] = {str(k): self.expand(v, scope, known, "Not expanded in service env") for k, v in svc["variables"].items()}
            for extra in ("command", "entrypoint"):
                if extra in svc:
                    self.rec(scope, f"services:{extra}", UNMAPPED, str(svc[extra]),
                             question=f"Service '{key}' sets `{extra}`. GitHub services cannot override it; use `options` or a step that starts the service.")
            out[key] = entry
            if has_container:
                self.rec(scope, "services", MAPPED, image, f"Service '{key}' is reachable by that name from the container job.")
            else:
                self.rec(scope, "services", APPROXIMATED, image,
                         f"Service '{key}': the job has no container, so the service is reachable on localhost, not by its name.",
                         question=f"Which ports does the job use for service '{key}'? Add `ports` and point the job at localhost.")
        return out

    def parallel(self, scope, parallel, env):
        if parallel is None:
            return None
        if isinstance(parallel, int):
            env["CI_NODE_INDEX"] = "${{ matrix.ci_node_index }}"
            env["CI_NODE_TOTAL"] = str(parallel)
            self.rec(scope, "parallel", APPROXIMATED, str(parallel),
                     f"Matrix `ci_node_index` 1..{parallel}; CI_NODE_INDEX and CI_NODE_TOTAL are set, but the script must do the splitting.")
            return {"fail-fast": False, "matrix": {"ci_node_index": list(range(1, parallel + 1))}}
        matrix = parallel.get("matrix") if isinstance(parallel, dict) else None
        if not isinstance(matrix, list) or not matrix:
            self.rec(scope, "parallel", UNMAPPED, str(parallel), question="`parallel` could not be read. What matrix is meant?")
            return None
        entries = [{k: listify(v) for k, v in e.items()} for e in matrix if isinstance(e, dict)]
        for e in entries:
            for k in e:
                env[str(k)] = "${{ matrix." + str(k) + " }}"
        if len(entries) == 1:
            result = {"fail-fast": False, "matrix": entries[0]}
        else:
            combos = []
            for e in entries:
                rows = [{}]
                for k, vals in e.items():
                    rows = [dict(r, **{k: v}) for r in rows for v in vals]
                combos += rows
            result = {"fail-fast": False, "matrix": {"include": combos}}
        self.rec(scope, "parallel:matrix", MAPPED, f"{len(entries)} matrix entr{'y' if len(entries) == 1 else 'ies'}",
                 "`strategy.matrix` (fail-fast off); each key is also exported as an env variable.")
        return result

    def cache_steps(self, scope, eff, own, known, gid):
        out = []
        for cache in listify(eff.get("cache")):
            if not isinstance(cache, dict):
                continue
            owner = scope if own else "global"
            paths = [str(p) for p in listify(cache.get("paths"))]
            if cache.get("untracked"):
                self.rec(owner, "cache:untracked", APPROXIMATED, "true", "Untracked files are not cached; only `paths` are.",
                         question="Which paths should the cache hold instead of 'all untracked files'?")
            if not paths:
                self.rec(owner, "cache", UNMAPPED, str(cache)[:100], question="A cache without `paths` cannot be translated. Which paths?")
                continue
            key = cache.get("key", "default")
            if isinstance(key, dict):
                files = [str(f) for f in listify(key.get("files"))]
                prefix = self.expand(key.get("prefix", ""), owner, known, "Not available in cache keys")
                hashed = "${{ runner.os }}-${{ hashFiles(" + ", ".join("'" + f.replace("'", "''") + "'" for f in files) + ") }}"
                key_text = f"{prefix}-{hashed}" if prefix else hashed
                self.rec(owner, "cache:key:files", MAPPED, str(key), "`hashFiles(...)` of the listed files.")
            else:
                key_text = self.expand(key, owner, known, "Not available in cache keys")
                key_text = "${{ runner.os }}-" + key_text
                self.rec(owner, "cache:key", MAPPED, str(key), "Key prefixed with the runner OS.")
            policy = str(cache.get("policy", "pull-push"))
            action = {"pull": "actions/cache/restore", "push": "actions/cache/save"}.get(policy, "actions/cache")
            with_ = {"path": "\n".join(paths) + "\n", "key": key_text}
            if cache.get("fallback_keys"):
                with_["restore-keys"] = "\n".join("${{ runner.os }}-" + self.expand(k, owner, known, "") for k in listify(cache["fallback_keys"])) + "\n"
            if cache.get("when") not in (None, "on_success"):
                self.rec(owner, "cache:when", APPROXIMATED, str(cache["when"]), "actions/cache saves only after a successful job.",
                         question="Must the cache also be saved when the job fails?")
            self.rec(owner, "cache", MAPPED, ", ".join(paths)[:100], f"`{action}` (policy {policy}); pin the action to a commit SHA.")
            out.append((self.uses_step(action, "Cache" if policy == "pull-push" else f"Cache ({policy})", with_), policy == "push"))
        return out

    def artifact_steps(self, scope, eff, job, gid, is_matrix, known):
        art = eff.get("artifacts")
        if not isinstance(art, dict):
            return []
        owner = scope if "artifacts" in job else "global"
        steps = []
        when = art.get("when", "on_success")
        cond = {"always": "always()", "on_failure": "failure()"}.get(when)
        name = f"{gid}-${{{{ strategy.job-index }}}}" if is_matrix else gid
        paths = [str(p) for p in listify(art.get("paths"))] + ["!" + str(e) for e in listify(art.get("exclude"))]
        if art.get("untracked"):
            self.rec(owner, "artifacts:untracked", APPROXIMATED, "true", "Untracked files are not uploaded; only `paths` are.",
                     question="Which paths hold the files that were 'untracked' in GitLab?")
        if art.get("paths"):
            with_ = {"name": name, "path": "\n".join(paths) + "\n", "if-no-files-found": "warn"}
            exp = art.get("expire_in")
            if exp is not None and str(exp).lower() != "never":
                mins = X.parse_minutes(exp)
                days = max(1, -(-mins // 1440)) if mins else None
                if days and days <= 90:
                    with_["retention-days"] = days
                    self.rec(owner, "artifacts:expire_in", MAPPED, str(exp), f"`retention-days: {days}`.")
                elif days:
                    with_["retention-days"] = 90
                    self.rec(owner, "artifacts:expire_in", APPROXIMATED, str(exp), "GitHub keeps artifacts at most 90 days; set to 90.")
                else:
                    self.rec(owner, "artifacts:expire_in", UNMAPPED, str(exp), question=f"Could not read expire_in '{exp}'. How many days?")
            elif exp is not None:
                self.rec(owner, "artifacts:expire_in", APPROXIMATED, "never", "GitHub has no 'never'; the repository default retention applies.")
            step = self.uses_step("actions/upload-artifact", "Upload artifacts", with_)
            if cond:
                step["if"] = cond
            steps.append(step)
            self.rec(owner, "artifacts:paths", MAPPED, ", ".join(paths)[:100],
                     "`actions/upload-artifact`; later jobs download it (see their download steps).")
            if art.get("name"):
                self.rec(owner, "artifacts:name", APPROXIMATED, str(art["name"]),
                         f"Artifacts are named after the job (`{gid}`) so later jobs can find them; the GitLab name was not used.")
        for flag in ("expose_as", "public", "access"):
            if flag in art:
                self.rec(owner, f"artifacts:{flag}", UNMAPPED, str(art[flag]),
                         question=f"`artifacts:{flag}` (artifact visibility in the merge request) has no equivalent. Is it needed?")
        reports = art.get("reports") if isinstance(art.get("reports"), dict) else {}
        for kind, value in reports.items():
            if kind == "junit":
                files = [str(p) for p in listify(value)]
                step = self.uses_step("actions/upload-artifact", "Upload JUnit reports",
                                      {"name": f"junit-{name}", "path": "\n".join(files) + "\n", "if-no-files-found": "warn"})
                step["if"] = "always()"
                steps.append(step)
                self.rec(owner, "artifacts:reports:junit", APPROXIMATED, ", ".join(files)[:100],
                         "Uploaded as a plain artifact; GitHub shows no test report from it without a test-reporter action.",
                         question="Should a test-report action publish the JUnit results in the pull request?")
            else:
                self.rec(owner, f"artifacts:reports:{kind}", UNMAPPED, str(value)[:100],
                         question=f"`artifacts:reports:{kind}` feeds a GitLab feature with no direct GitHub equivalent. What should replace it?")
        return steps

    def deps(self, name, job, ids, by_stage, stages, resolved, info):
        """Return (needs ids, download step specs)."""
        scope = f"job:{name}"
        needs, no_artifacts = [], set()
        explicit = job.get("needs")
        stage = str(job.get("stage", "test"))
        if stage not in stages:
            stage = "test"
        if explicit is not None:
            for n in listify(explicit):
                if isinstance(n, str):
                    target, art = n, True
                elif isinstance(n, dict) and n.get("job") and not (n.get("project") or n.get("pipeline")):
                    target, art = n["job"], n.get("artifacts", True)
                    if n.get("optional"):
                        self.rec(scope, "needs:optional", APPROXIMATED, target,
                                 "GitHub has no optional needs; the dependency is required, so a skipped job skips this one too.",
                                 question=f"Job '{target}' was optional. Should this job still run when '{target}' is skipped (add `if: always() && ...`)?")
                    if n.get("parallel"):
                        self.rec(scope, "needs:parallel", APPROXIMATED, target, "Depends on every matrix leg of the job.")
                else:
                    self.rec(scope, "needs (other project/pipeline)", UNMAPPED, str(n)[:100],
                             question="This `needs` points at another project or pipeline. How should the dependency work in GitHub?")
                    continue
                if target not in ids:
                    self.rec(scope, "needs", UNMAPPED, str(target), question=f"`needs: {target}` names a job that does not exist or is hidden. Which job is meant?")
                    continue
                needs.append(target)
                if art is False:
                    no_artifacts.add(target)
                    self.rec(scope, "needs:artifacts:false", MAPPED, target, "No artifact download step for that job.")
            if explicit == [] or not listify(explicit):
                self.rec(scope, "needs: []", MAPPED, "[]", "No `needs`: the job starts without waiting for earlier stages.")
            else:
                self.rec(scope, "needs", MAPPED, ", ".join(needs), "Same dependencies.")
            candidates = list(needs)
        else:
            i = stages.index(stage)
            prev = []
            for s in reversed(stages[:i]):
                if by_stage.get(s):
                    prev = by_stage[s]
                    break
            needs = list(prev)
            candidates = [n for s in stages[:i] for n in by_stage.get(s, [])]
            if needs:
                self.rec(scope, "stage order", MAPPED, stage, f"Waits for every job of the previous stage.")
        # artifact downloads
        deps_kw = job.get("dependencies")
        if deps_kw is not None:
            sources = [d for d in listify(deps_kw) if d in ids]
            self.rec(scope, "dependencies", MAPPED, str(deps_kw), "Artifacts are downloaded only from the listed jobs.")
            for d in sources:
                if d not in needs:
                    needs.append(d)
        else:
            sources = [c for c in candidates if c not in no_artifacts]
        downloads = []
        for d in sources:
            produced = self.produces(resolved.get(d, {}))
            if not produced:
                continue
            matrix = resolved[d].get("parallel") is not None
            path = self.download_path(resolved[d])
            with_ = ({"pattern": f"{ids[d]}-*", "merge-multiple": True} if matrix else {"name": ids[d]})
            with_["path"] = path
            downloads.append({"name": d, "with": with_})
            if d not in needs:
                needs.append(d)
            self.rec(scope, "artifact download", APPROXIMATED, d,
                     "GitHub uploads files relative to their common folder, so check the download `path` matches what the scripts expect.")
        order = {n: k for k, n in enumerate(ids)}
        return [ids[n] for n in sorted(set(needs), key=lambda n: order[n])], downloads

    @staticmethod
    def produces(job):
        art = job.get("artifacts")
        return isinstance(art, dict) and bool(art.get("paths"))

    @staticmethod
    def download_path(job):
        paths = [str(p).rstrip("/") for p in listify(job["artifacts"].get("paths"))]
        if len(paths) == 1 and not re.search(r"[*?\[]", paths[0]):
            last = paths[0].split("/")[-1]
            if "." in last.lstrip("."):
                return "/".join(paths[0].split("/")[:-1]) or "."
            return paths[0]
        return "."

    # ---- assemble -------------------------------------------------------------------------
    def workflow(self, order, ids, built, info, stages):
        on = {}
        sources = set(self.sources)
        for name in order:
            sources |= info[name]["sources"]
            if not info[name]["sources"]:
                sources.add("push")
        if not sources & {"push", "pull_request", "schedule"}:
            sources.add("push")
        if "push" in sources:
            on["push"] = None
        if "pull_request" in sources:
            on["pull_request"] = None
        wd = {"inputs": self.dispatch_inputs} if self.dispatch_inputs else None
        on["workflow_dispatch"] = wd
        self.rec("global", "workflow triggers", MAPPED, "pipeline sources",
                 "`on:` built from the sources the jobs use: " + ", ".join(k for k in on) + ". `workflow_dispatch` replaces 'Run pipeline'.")
        pr = "pull_request" in on
        skippable = set()
        for name in order:
            inf = info[name]
            parts = list(inf.get("if_parts") or [])
            if inf.get("guard") and pr:
                parts.append("github.event_name != 'pull_request'")
            inf["final_if"] = parts
            if parts or built[name].get("if") is False:
                skippable.add(name)
        for name in order:
            inf, job = info[name], built[name]
            if job.get("if") is False:       # a disabled stub (trigger job)
                built[name] = order_job(job)
                continue
            parts = list(inf["final_if"])
            needed = [n for n in order if ids[n] in (job.get("needs") or [])]
            if any(n in skippable for n in needed) and not inf.get("status_fn") and "uses" not in job:
                parts.insert(0, "!failure() && !cancelled()")
                self.cur_items = inf["items"]
                self.rec(f"job:{name}", "needs on skippable jobs", MAPPED, ", ".join(n for n in needed if n in skippable),
                         "A needed job may be skipped by its rules; `!failure() && !cancelled()` keeps this job running, as in GitLab.")
            # A job that downloads artifacts needs its producer to have run. `!failure() && !cancelled()` lets the job start
            # when the producer was skipped, and the download then fails. Requiring `success` turns that into a skipped job
            # (GitLab would start it without the files). Not for failure()/always() jobs: their download steps tolerate a
            # missing artifact instead (continue-on-error), and a success condition would stop them from running.
            if not inf.get("status_fn") and "uses" not in job:
                gone = [n for n in inf.get("download_from", []) if n in skippable]
                for n in gone:
                    parts.append(f"needs.{ids[n]}.result == 'success'")
                if gone:
                    self.cur_items = inf["items"]
                    self.rec(f"job:{name}", "artifact download from skippable job", MAPPED, ", ".join(gone),
                             "The job runs only when the job it downloads artifacts from succeeded (`needs.<job>.result == 'success'`); "
                             "a skipped producer skips this job instead of failing the download.")
            if parts:
                text = " && ".join(f"({p})" if " || " in p and len(parts) > 1 else p for p in parts)
                job["if"] = text if text not in ("true", "false") else (text == "true")
            built[name] = order_job(job)
        wf = {"name": "CI", "on": on, "permissions": {"contents": "read"}}
        genv = dict(self.global_env)
        if genv:
            wf["env"] = genv
        wf["jobs"] = {ids[n]: built[n] for n in order}
        return wf


JOB_ORDER = ("name", "needs", "if", "runs-on", "uses", "with", "container", "services", "timeout-minutes", "continue-on-error",
             "environment", "concurrency", "permissions", "strategy", "env", "steps")


def order_job(job):
    out = {k: job[k] for k in JOB_ORDER if k in job}
    out.update({k: v for k, v in job.items() if k not in out})
    return out


def resolved_job(conv, name):
    return conv.data.get(name) if isinstance(conv.data.get(name), dict) else {}


def _status_of(items, by_id):
    statuses = {by_id[i]["status"] for i in items}
    return UNMAPPED if UNMAPPED in statuses else APPROXIMATED if APPROXIMATED in statuses else MAPPED


def _match_template(templates, name, job):
    if not templates:
        return None
    text = json.dumps(job.get("script", ""), default=str)
    for t in templates.get("templates", []):
        m = t.get("match", {})
        if "stage" in m and str(job.get("stage", "test")) != m["stage"]:
            continue
        if "name" in m and not re.search(m["name"], name):
            continue
        if "script_contains" in m and m["script_contains"] not in text:
            continue
        if not m:
            continue
        return t
    return None


def convert(repo, templates=None, out_dir=".github/workflows", workflow_name="ci.yml", manual_baseline_minutes=None):
    """Convert the GitLab pipeline in `repo`. `templates` is the path of a golden-templates YAML file (optional)."""
    from . import verify
    repo = Path(repo).resolve()
    rep = Report()
    data = load_pipeline(repo, rep)
    tpl = None
    if templates:
        try:
            tpl = yaml.safe_load(Path(templates).read_text(encoding="utf-8")) or {}
        except (OSError, yaml.YAMLError) as exc:
            raise MigrationError(f"cannot read the templates file {templates}: {exc}")
    rel_workflow = f"{str(out_dir).strip('/')}/{workflow_name}"
    conv = Converter(data, rep, tpl, rel_workflow)
    order, ids, built, info, stages = conv.convert_all()
    # golden templates replace matching job bodies
    if tpl:
        resolved_jobs = {n: conv.resolve(n) for n in order}
        for name in order:
            t = _match_template(tpl, name, resolved_jobs[name])
            if not t:
                continue
            base = t.get("uses") or f"{tpl.get('repo', '')}/{str(t.get('workflow', '')).lstrip('/')}"
            ref = t.get("ref") or tpl.get("ref")
            if not ref:
                raise MigrationError(f"template '{t.get('kind')}' has no ref")
            uses = Commented(f"{base}@{ref}", PIN_COMMENT) if not re.fullmatch(r"[0-9a-f]{40}", str(ref)) else f"{base}@{ref}"
            rep.actions[f"{base}@{ref}"] = bool(re.fullmatch(r"[0-9a-f]{40}", str(ref)))
            old = built[name]
            new = {k: old[k] for k in ("name", "needs", "if") if k in old}
            new["uses"] = uses
            if t.get("with"):
                new["with"] = t["with"]
            new[Note("secrets: pass the secrets the template documents, one by one")] = None
            built[name] = new
            conv.cur_items = info[name]["items"]
            conv.rec(f"job:{name}", "golden template", APPROXIMATED, str(t.get("kind")),
                     f"The job body was replaced by the reusable workflow {base}@{ref}; the original script, cache and artifacts "
                     "were not migrated.", question=f"Check that template '{t.get('kind')}' covers everything job '{name}' did (script, "
                                                    "cache, artifacts, variables) and pass its secrets.")
    wf = conv.workflow(order, ids, built, info, stages)
    header = ("# Generated from .gitlab-ci.yml by the factory migrate-ci converter. Review MIGRATION.md before merging.\n")
    text = dump_workflow(wf, header)
    files = {rel_workflow: text}
    # actions list
    rep.generated = [rel_workflow]
    by_id = {i["id"]: i for i in rep.items}
    hashes = verify.job_hashes(text)
    emitted_names = set()
    for name in order:
        items = sorted(info[name]["items"])
        rep.jobs.append({"name": name, "id": ids[name], "stage": str(resolved_stage(conv, name)), "emitted": True,
                         "status": _status_of(items, by_id) if items else MAPPED, "items": items, "hash": hashes.get(ids[name], "")})
        emitted_names.add(name)
    counts = rep.counts()
    report = {
        "version": 1,
        "source": {"files": rep.source_files},
        "generated": rep.generated,
        "summary": {"jobs": len(rep.jobs), "jobs_emitted": len(emitted_names), **counts, "open": counts[APPROXIMATED] + counts[UNMAPPED]},
        "workflow_hash": verify.workflow_hash(text),
        "workflow_open": any(i["status"] != MAPPED and i["scope"] in ("global", "file:.gitlab-ci.yml") for i in rep.items),
        "jobs": rep.jobs,
        "items": rep.items,
        "questions": rep.questions(),
        "third_party_actions": [{"uses": u, "pinned": p} for u, p in sorted(rep.actions.items())],
        "unresolved_variables": conv.unresolved,
        "manual_baseline_minutes": manual_baseline_minutes,
    }
    report["pr_body"] = pr_body(report)
    return Conversion(files, report, render_markdown(report))


def resolved_stage(conv, name):
    return conv.data[name].get("stage", "test") if isinstance(conv.data.get(name), dict) else ""


def migration_input(report):
    """The `migration` input of the migrate-ci bundle: what the agent needs to know, without the whole report."""
    s = report["summary"]
    return {
        "report_path": "migration-report.json",
        "summary": f"{s['mapped']} mapped, {s['approximated']} approximated, {s['unmapped']} unmapped ({s['jobs']} source jobs)",
        "mapping_summary": {"mapped": s["mapped"], "approximated": s["approximated"], "unmapped": s["unmapped"], "jobs": s["jobs"]},
        "source_files": report["source"]["files"],
        "generated": report["generated"],
        "pr_body": report["pr_body"],
        "open_items": [{k: i[k] for k in ("id", "scope", "construct", "status", "source", "note", "question")}
                       for i in report["items"] if i["status"] != "mapped" and i["question"]],
    }


def pr_body(report):
    s = report["summary"]
    return "\n".join([
        "## Migration summary", "",
        f"GitLab CI migrated to GitHub Actions by the deterministic converter ({', '.join('`' + f + '`' for f in report['source']['files'])} "
        f"to {', '.join('`' + f + '`' for f in report['generated'])}).", "",
        f"Mapping: **{s['mapped']} mapped**, **{s['approximated']} approximated**, **{s['unmapped']} unmapped** "
        f"({s['jobs']} source jobs, {s['jobs_emitted']} emitted).", "",
        "Approximated and unmapped items are open questions for a person. Details: [MIGRATION.md](MIGRATION.md).", ""])


def write_outputs(conv, repo, report_dir=".", force=False):
    """Write the workflow(s), migration-report.json and MIGRATION.md into `repo`. Returns the list of paths written."""
    repo = Path(repo)
    targets = {}
    for rel, text in conv.files.items():
        targets[repo / rel] = text
    targets[repo / report_dir / "migration-report.json"] = json.dumps(conv.report, indent=2) + "\n"
    targets[repo / report_dir / "MIGRATION.md"] = conv.markdown
    clash = [str(p.relative_to(repo)) for p, t in targets.items() if p.exists() and p.read_text(encoding="utf-8") != t]
    if clash and not force:
        raise MigrationError("these files already exist and differ (use --force to overwrite): " + ", ".join(clash))
    for p, t in targets.items():
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(t, encoding="utf-8")
    return [str(p.relative_to(repo)) for p in targets]
