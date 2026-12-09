"""Read .gitlab-ci.yml and its `include: local:` files into one merged mapping."""
import glob
import re
from pathlib import Path

import yaml

from .report import APPROXIMATED, MAPPED, UNMAPPED


class MigrationError(Exception):
    pass


class Reference(list):
    """A `!reference [job, key]` tag. It is kept as a marker so the converter can report it."""


class _Loader(yaml.SafeLoader):
    pass


_Loader.add_constructor("!reference", lambda loader, node: Reference(loader.construct_sequence(node)))
# Any other custom tag is kept as plain text instead of failing the whole file.
_Loader.add_multi_constructor("!", lambda loader, suffix, node: loader.construct_scalar(node)
                              if isinstance(node, yaml.ScalarNode) else None)

ANCHOR_RE = re.compile(r"(^|\s)(&[A-Za-z0-9_-]+|\*[A-Za-z0-9_-]+)(\s|$)|^\s*<<\s*:", re.M)


def deep_merge(base, over):
    """GitLab-style merge: hashes merge recursively, everything else (lists, scalars) is replaced by `over`."""
    if isinstance(base, dict) and isinstance(over, dict):
        merged = dict(base)
        for key, value in over.items():
            merged[key] = deep_merge(base[key], value) if key in base else value
        return merged
    return over


def _read_yaml(path):
    try:
        text = path.read_text(encoding="utf-8")
        data = yaml.load(text, Loader=_Loader)
    except (OSError, yaml.YAMLError) as exc:
        raise MigrationError(f"cannot read {path}: {exc}")
    if data is None:
        data = {}
    if not isinstance(data, dict):
        raise MigrationError(f"{path} is not a YAML mapping")
    return text, data


def _include_entries(value):
    entries = []
    for item in value if isinstance(value, list) else [value]:
        if isinstance(item, str):
            entries.append({"remote": item} if re.match(r"https?://", item) else {"local": item})
        elif isinstance(item, dict):
            entries.append(item)
    return entries


def load_pipeline(repo, report, entry=".gitlab-ci.yml"):
    """Return the merged pipeline mapping. Includes and anchors are recorded in `report`."""
    repo = Path(repo).resolve()
    main = repo / entry
    if not main.is_file():
        raise MigrationError(f"{entry} not found in {repo}")
    seen = []

    def load(path, rel, depth=0):
        if rel in seen:
            return {}
        seen.append(rel)
        text, data = _read_yaml(path)
        if ANCHOR_RE.search(text):
            report.add(f"file:{rel}", "YAML anchors / merge keys", MAPPED, "&anchor, *alias, <<:",
                       "Resolved while reading; the generated workflow has the values written out.")
        merged = {}
        includes = data.pop("include", None)
        for inc in _include_entries(includes) if includes is not None else []:
            if depth > 10:
                raise MigrationError("includes are nested more than 10 levels deep")
            merged = deep_merge(merged, load_include(inc, rel, depth))
        return deep_merge(merged, data)

    def load_include(inc, parent, depth):
        scope = f"file:{parent}"
        for kind in ("remote", "project", "template", "component"):
            if kind in inc:
                what = inc[kind] if kind != "project" else f"{inc.get('project')}:{inc.get('file')}"
                report.add(scope, f"include:{kind}", UNMAPPED, what,
                           question=f"include:{kind} '{what}' is not in this repository, so it was not read and its jobs "
                                    "are missing from the output. Provide the file (or copy it into the repo) and run again, "
                                    "or say which GitHub reusable workflow replaces it.")
                return {}
        if "local" not in inc:
            report.add(scope, "include (unknown form)", UNMAPPED, str(inc))
            return {}
        patterns = inc["local"] if isinstance(inc["local"], list) else [inc["local"]]
        result = {}
        for pattern in patterns:
            rel_pattern = str(pattern).lstrip("/")
            matches = sorted(glob.glob(str(repo / rel_pattern), recursive=True))
            files = [Path(m) for m in matches if Path(m).is_file()]
            if not files:
                report.add(scope, "include:local", UNMAPPED, pattern,
                           question=f"include:local '{pattern}' matches no file in the repository. Was it generated or "
                                    "moved? Provide it and run again.")
                continue
            for f in files:
                resolved = f.resolve()
                if repo != resolved and repo not in resolved.parents:
                    report.add(scope, "include:local", UNMAPPED, pattern,
                               question=f"include:local '{pattern}' points outside the repository and was ignored.")
                    continue
                rel = str(resolved.relative_to(repo))
                result = deep_merge(result, load(resolved, rel, depth + 1))
                report.add(scope, "include:local", MAPPED, rel, "Read and merged (the including file wins on conflicts).")
        for extra in ("rules", "inputs"):
            if extra in inc:
                report.add(scope, f"include:{extra}", APPROXIMATED, str(inc[extra]),
                           f"include:{extra} was ignored; the included file is always merged.",
                           question=f"include:{extra} on '{inc['local']}' was ignored. Is the include meant to be conditional?")
        return result

    data = load(main, entry)
    report.source_files = list(seen)
    return data
