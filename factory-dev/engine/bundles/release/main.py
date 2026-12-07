#!/usr/bin/env python3
"""release bundle: build release notes markdown from the items of one app. Deterministic, no model.

Reads $INPUT_JSON, writes $OUTPUT_DIR/result.json and $OUTPUT_DIR/notes.md. Rules are in README.md.
"""
import json
import os
import re

TYPE_ORDER = ["feature", "bug", "vuln", "pentest", "chore"]
SUMMARY_STUB = (
    "_A model summary was asked for (bundles.release.summarise), but the summary agent is not built yet. "
    "The list below is the full record of this release._"
)


def clean(text):
    """One line of plain text: markdown and HTML control characters are neutralised, length is capped."""
    text = re.sub(r"\s+", " ", str(text or "")).strip()
    text = re.sub(r"[<>]", "", text)
    return text.replace("[", "(").replace("]", ")")[:200]


def pr_link(pr):
    """A PR entry is {ref, url} or an 'owner/repo#n' string."""
    if isinstance(pr, dict):
        ref, url = clean(pr.get("ref")), str(pr.get("url") or "")
    else:
        ref, url = clean(pr), ""
    return f"[{ref}]({url})" if ref and url.startswith("https://") else ref


def proof_text(item):
    proof = item.get("proof")
    if isinstance(proof, dict) and isinstance(proof.get("checks_total"), int) and proof["checks_total"] > 0:
        return f"{proof.get('checks_passed', 0)}/{proof['checks_total']} checks passed"
    return "no proof recorded"


def item_line(item):
    prs = ", ".join(filter(None, (pr_link(p) for p in item.get("prs") or [])))
    number = item.get("number")
    link = f"[#{number}]({item['url']})" if str(item.get("url") or "").startswith("https://") else f"#{number}"
    parts = [f"{clean(item.get('title'))} ({link})"]
    if prs:
        parts.append(f"PRs: {prs}")
    parts.append(proof_text(item))
    return "- " + " - ".join(parts)


def group_by_type(items):
    groups = {}
    for item in items:
        groups.setdefault(item.get("type") or "other", []).append(item)
    ordered = [t for t in TYPE_ORDER if t in groups] + sorted(t for t in groups if t not in TYPE_ORDER)
    return [(t, groups[t]) for t in ordered]


TITLES = {"feature": "Features", "bug": "Bug fixes", "vuln": "Security fixes", "pentest": "Pen-test fixes", "chore": "Chores", "other": "Other"}


def build_notes(app, version, items, summarise, run_url):
    lines = [f"# {clean(app)} {clean(version)}", "", f"{len(items)} item(s) shipped."]
    if summarise:
        lines += ["", SUMMARY_STUB]
    for kind, group in group_by_type(items):
        lines += ["", f"## {TITLES.get(kind, clean(kind).title())}", ""]
        lines += [item_line(i) for i in sorted(group, key=lambda i: i.get("number") or 0)]
    if run_url:
        lines += ["", f"Release run: {run_url}"]
    return "\n".join(lines) + "\n"


def all_prs(items):
    seen = []
    for item in items:
        for pr in item.get("prs") or []:
            ref = pr.get("ref") if isinstance(pr, dict) else str(pr)
            if ref and ref not in seen:
                seen.append(ref)
    return seen


def run(data):
    items = [i for i in data.get("items") or [] if isinstance(i, dict) and isinstance(i.get("number"), int)]
    if not items:
        return {"status": "needs_human", "summary": "No ready-to-release items, so there is nothing to put in the notes.",
                "questions": ["Move at least one item to ready-to-release, then run the release again."]}, ""
    config = data.get("config") if isinstance(data.get("config"), dict) else {}
    settings = (config.get("bundles") or {}).get("release") or {}
    summarise = settings.get("summarise") is True
    notes = build_notes(data["app"], data["version"], items, summarise, data.get("run_url") or "")
    result = {
        "status": "success",
        "summary": f"Release notes for {len(items)} item(s)" + (" (summary requested, agent not built yet)" if summarise else ""),
        "outputs": {
            "notes": notes,
            "version": data["version"],
            "items": sorted(i["number"] for i in items),
            "prs": all_prs(items),
            "summarised": False,
        },
    }
    return result, notes


def main():
    with open(os.environ["INPUT_JSON"], encoding="utf-8") as f:
        data = json.load(f)
    out_dir = os.environ["OUTPUT_DIR"]
    os.makedirs(out_dir, exist_ok=True)
    result, notes = run(data)
    if notes:
        with open(os.path.join(out_dir, "notes.md"), "w", encoding="utf-8") as f:
            f.write(notes)
    with open(os.path.join(out_dir, "result.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, indent=2)


if __name__ == "__main__":
    main()
