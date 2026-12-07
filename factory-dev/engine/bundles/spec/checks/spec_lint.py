#!/usr/bin/env python3
"""spec_lint: deterministic check on the spec the agent wrote.

Env: RESULT_PATH (result.json), WORKSPACE (folder holding specs/), INPUT_JSON (optional, for the
work item labels). Exit 0 = ok, 1 = problems (printed one per line).
"""
import json
import os
import re
import sys

# (name, words that must appear in a `## ` heading)
SECTIONS = [
    ("Problem & users", "problem"),
    ("Acceptance criteria", "acceptance"),
    ("Out of scope", "out of scope"),
    ("Affected apps & repos", "affected"),
    ("Design", "design"),
    ("Slices", "slices"),
    ("Test plan", "test plan"),
    ("Risks, open questions, rollback", "risks"),
]


def split_sections(text):
    """Return [(lowercase heading, body)] for `## ` headings."""
    sections, heading, lines = [], None, []
    for line in text.splitlines():
        if line.startswith("## "):
            if heading is not None:
                sections.append((heading, "\n".join(lines)))
            heading, lines = line[3:].strip().lower(), []
        elif heading is not None:
            lines.append(line)
    if heading is not None:
        sections.append((heading, "\n".join(lines)))
    return sections


def is_tier2(result, input_data):
    labels = [str(x) for x in (result.get("labels") or [])]
    item = (input_data or {}).get("work_item") or {}
    for label in item.get("labels") or []:
        labels.append(label.get("name", "") if isinstance(label, dict) else str(label))
    return "tier:2" in labels


def check_slices(slices, criteria):
    problems = []
    if not isinstance(slices, list) or not slices:
        return ["slices.json must be a non-empty list"]
    ids = [s.get("id") for s in slices if isinstance(s, dict)]
    for i, s in enumerate(slices, 1):
        where = f"slices.json item {i}"
        if not isinstance(s, dict):
            problems.append(f"{where}: must be an object")
            continue
        if not isinstance(s.get("id"), int) or isinstance(s.get("id"), bool):
            problems.append(f"{where}: id must be an integer")
        if not (isinstance(s.get("repo"), str) and re.fullmatch(r"[^/\s]+/[^/\s]+", s["repo"])):
            problems.append(f"{where}: repo must look like owner/name")
        if not (isinstance(s.get("title"), str) and s["title"].strip()):
            problems.append(f"{where}: title must be a non-empty string")
        for key in ("acceptance", "depends_on"):
            value = s.get(key)
            if not (isinstance(value, list) and all(isinstance(n, int) and not isinstance(n, bool) for n in value)):
                problems.append(f"{where}: {key} must be a list of integers")
        if isinstance(s.get("acceptance"), list):
            for n in s["acceptance"]:
                if n not in criteria:
                    problems.append(f"{where}: acceptance {n} is not a numbered criterion in spec.md")
        if isinstance(s.get("depends_on"), list):
            for n in s["depends_on"]:
                if n not in ids:
                    problems.append(f"{where}: depends_on {n} is not a slice id")
                elif n == s.get("id"):
                    problems.append(f"{where}: a slice cannot depend on itself")
    int_ids = [n for n in ids if isinstance(n, int)]
    if len(set(int_ids)) != len(int_ids):
        problems.append("slices.json: ids must be unique")
    return problems


def lint(result, workspace, input_data):
    outputs = result.get("outputs") or {}
    spec_dir = outputs.get("spec_dir")
    if not spec_dir:
        return ["result.json has no outputs.spec_dir"]
    root = os.path.realpath(workspace)
    folder = os.path.realpath(os.path.join(root, spec_dir))
    if not folder.startswith(root + os.sep):
        return [f"outputs.spec_dir '{spec_dir}' is outside the workspace"]

    spec_path = os.path.join(folder, "spec.md")
    if not os.path.isfile(spec_path):
        return [f"{spec_dir}/spec.md not found"]
    text = open(spec_path, encoding="utf-8").read()
    sections = split_sections(text)
    problems = []

    for name, keyword in SECTIONS:
        if not any(keyword in heading for heading, _ in sections):
            problems.append(f"spec.md is missing the section '## {name}'")

    criteria = []
    for heading, body in sections:
        if "acceptance" in heading:
            criteria = [int(n) for n in re.findall(r"^\s*(\d+)[.)]\s+\S", body, re.MULTILINE)]
            if not criteria:
                problems.append("Acceptance criteria must be a numbered list (1. 2. ...)")
            break

    if is_tier2(result, input_data):
        lower = text.lower()
        if not re.search(r"\bcontracts?\b", lower):
            problems.append("Tier 2 spec must describe contracts (API or schema)")
        if "rollback" not in lower:
            problems.append("Tier 2 spec must include a rollback note")

    slices_path = os.path.join(folder, "slices.json")
    if not os.path.isfile(slices_path):
        problems.append(f"{spec_dir}/slices.json not found")
    else:
        try:
            slices = json.load(open(slices_path, encoding="utf-8"))
        except ValueError as e:
            problems.append(f"slices.json is not valid JSON: {e}")
        else:
            problems += check_slices(slices, criteria)
    return problems


def main():
    result = json.load(open(os.environ["RESULT_PATH"]))
    if result.get("status") != "success":
        print("spec_lint: skipped (result is not success)")
        print("PROOF: skipped, the result is not a success")
        return 0
    input_data = None
    if os.environ.get("INPUT_JSON"):
        input_data = json.load(open(os.environ["INPUT_JSON"]))
    problems = lint(result, os.environ["WORKSPACE"], input_data)
    for p in problems:
        print(f"spec_lint: {p}")
    if problems:
        print(f"PROOF: FAILED, {problems[0]}")
        return 1
    print("spec_lint: ok")
    spec_dir = result["outputs"]["spec_dir"]
    slices = json.load(open(os.path.join(os.environ["WORKSPACE"], spec_dir, "slices.json"), encoding="utf-8"))
    print(f"PROOF: {spec_dir} has all {len(SECTIONS)} sections and {len(slices)} valid slice(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
