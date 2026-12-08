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
    ("Must not change", "must not change"),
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


TIER1_MAX_CRITERIA = 5
TIER1_MAX_DESIGN_LINES = 10


def split_criteria(body):
    """Return {number: text} for the numbered items; text includes the lines under the item."""
    items, number = {}, None
    for line in body.splitlines():
        m = re.match(r"\s*(\d+)[.)]\s+\S", line)
        if m:
            number = int(m.group(1))
            items[number] = line
        elif number is not None:
            items[number] += "\n" + line
    return items


def numbers_in(text):
    """All whole numbers in text; 'N to M' and 'N-M' count every number between."""
    found = set()
    for a, b in re.findall(r"(\d+)\s*(?:to|-|\u2013)\s*(\d+)", text):
        found.update(range(int(a), int(b) + 1))
    found.update(int(n) for n in re.findall(r"\d+", text))
    return found


def check_criteria_form(items):
    problems = []
    for n, text in items.items():
        if not re.search(r"\bshall\b", text, re.IGNORECASE):
            problems.append(f"Criterion {n} must say what the system SHALL do (WHEN ... the system SHALL ...)")
        if not re.search(r"\bexample\s*:", text, re.IGNORECASE):
            problems.append(f"Criterion {n} needs one concrete example on a line starting 'Example:' (input, then expected result)")
    return problems


def check_tier1(items, sections):
    problems = []
    if len(items) > TIER1_MAX_CRITERIA:
        problems.append(f"Tier 1 spec has {len(items)} acceptance criteria; the most allowed is {TIER1_MAX_CRITERIA}. Keep the ones that would catch a wrong build")
    for heading, body in sections:
        if "design" in heading:
            lines = [x for x in body.splitlines() if x.strip()]
            if len(lines) > TIER1_MAX_DESIGN_LINES:
                problems.append(f"Tier 1 Design has {len(lines)} lines; the most allowed is {TIER1_MAX_DESIGN_LINES}")
        if re.search(r"\bas an? [^.\n]{1,60}, i (want|need|can)\b", body, re.IGNORECASE):
            problems.append("Tier 1 spec must not use user stories ('As a ..., I want ...'); state the problem in plain words")
    return problems


def check_coverage(slices, items, sections):
    """Every criterion is covered by a slice and named in the Test plan."""
    problems = []
    if isinstance(slices, list):
        covered = set()
        for s in slices:
            if isinstance(s, dict) and isinstance(s.get("acceptance"), list):
                covered.update(n for n in s["acceptance"] if isinstance(n, int))
        for n in items:
            if n not in covered:
                problems.append(f"Criterion {n} is not covered by any slice in slices.json")
    plan = "\n".join(body for heading, body in sections if "test plan" in heading)
    mentioned = numbers_in(plan)
    for n in items:
        if n not in mentioned:
            problems.append(f"Test plan does not mention criterion {n} (write e.g. 'criterion {n}')")
    return problems


def check_slices(slices, criteria):
    problems = []
    if not isinstance(slices, list) or not slices:
        return ["slices.json must be a non-empty list"]
    ids = [s.get("id") for s in slices if isinstance(s, dict)]
    earlier = set()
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
                elif n not in earlier:
                    problems.append(f"{where}: depends_on {n} must be an earlier slice in the list")
        earlier.add(s.get("id"))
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

    items = {}
    for heading, body in sections:
        if "acceptance" in heading:
            items = split_criteria(body)
            if not items:
                problems.append("Acceptance criteria must be a numbered list (1. 2. ...)")
            break
    criteria = list(items)
    problems += check_criteria_form(items)

    if not is_tier2(result, input_data):
        problems += check_tier1(items, sections)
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
            problems += check_coverage(slices, items, sections)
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
