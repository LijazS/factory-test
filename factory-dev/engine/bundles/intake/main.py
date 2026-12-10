#!/usr/bin/env python3
"""intake bundle: classify a new work item. Deterministic, no model.

Reads $INPUT_JSON, writes $OUTPUT_DIR/result.json. Never closes issues.
Rules are documented in README.md.
"""
import json
import os
import re

TYPES = ["feature", "bug", "vuln", "pentest", "chore"]
NEXT_BY_TYPE = {
    "feature": "spec-drafting",
    "chore": "spec-drafting",
    "bug": "fixing",
    "vuln": "fixing",
    "pentest": "fixing",
}

# (field key, test on the lowercased form label); first match wins.
FIELD_RULES = [
    ("app", lambda s: s.strip() == "app"),
    ("out_of_scope", lambda s: "out of scope" in s),
    ("problem", lambda s: "problem" in s),
    ("acceptance", lambda s: "acceptance" in s or "how will we know" in s),
    ("what_happened", lambda s: "what happened" in s),
    ("steps", lambda s: "steps" in s or "reproduce" in s),
    ("priority", lambda s: "priority" in s),
]

# Autonomy modes, lowest first (factory.schema.json). A sensor issue starts the fix at open-prs or higher.
STARTS_FIX = ["open-prs", "pass-on-its-own"]
# Intake type -> kind of work in receipts (the ladder tracks kinds, section 40).
KIND_OF_TYPE = {"bug": "bug", "vuln": "sec-fix", "feature": "feature"}
SENSOR_LABEL = "source:sensor"

REQUIRED_FIELDS = {
    "feature": [
        ("problem", "What problem are we solving, and for whom?"),
        ("acceptance", "How will we know it works? Give one testable statement per line."),
    ],
    "bug": [
        ("what_happened", "What happened (and what did you expect)?"),
        ("steps", "What are the steps to reproduce it?"),
    ],
}


def field_key(label):
    low = label.lower()
    for key, test in FIELD_RULES:
        if test(low):
            return key
    return re.sub(r"[^a-z0-9]+", "_", low).strip("_") or "field"


def parse_form(body):
    """Return {field: answer} from '### Label' sections. '_No response_' becomes ''."""
    fields = {}
    label = None
    lines = []

    def close():
        if label is not None:
            answer = "\n".join(lines).strip()
            fields[field_key(label)] = "" if answer == "_No response_" else answer

    for line in (body or "").splitlines():
        if line.startswith("### "):
            close()
            label, lines = line[4:].strip(), []
        elif label is not None:
            lines.append(line)
    close()
    return fields


def label_names(work_item):
    names = []
    for label in work_item.get("labels") or []:
        names.append(label.get("name", "") if isinstance(label, dict) else str(label))
    return names


def normalise(title):
    title = re.sub(r"[^a-z0-9\s]", "", (title or "").lower())
    return " ".join(title.split())


def pick_type(labels):
    for name in labels:
        if name.startswith("type:") and name[5:] in TYPES:
            return name[5:]
    return "feature"


def pick_app(apps, wanted):
    """Return the app dict, or None when it cannot be decided."""
    for app in apps:
        if wanted and app.get("name", "").lower() == wanted.strip().lower():
            return app
    if len(apps) == 1:
        return apps[0]
    return None


def pick_tier(config, app, labels, title):
    repos = app.get("repos") or []
    if app.get("criticality") == "critical" or any(r.get("sensitive") for r in repos):
        return 2
    tier0 = ((config.get("policies") or {}).get("risk_tiers") or {}).get("tier0") or []
    title = (title or "").lower()
    for kind in tier0:
        if kind in labels or kind.replace("-", " ") in title:
            return 0
    return 1


def main():
    data = json.load(open(os.environ["INPUT_JSON"]))
    work_item = data.get("work_item") or {}
    config = data.get("config") or {}
    apps = config.get("apps") or []
    labels_in = label_names(work_item)
    number = work_item.get("number")
    title = work_item.get("title", "")

    fields = parse_form(work_item.get("body", ""))
    item_type = pick_type(labels_in)
    sensor = SENSOR_LABEL in labels_in
    wanted_app = fields.get("app")
    if sensor and not wanted_app:  # sensor issues have no form; the sensor labelled the app
        wanted_app = next((n[4:] for n in labels_in if n.startswith("app:")), None)
    app = pick_app(apps, wanted_app)
    questions = []

    if app is None:
        names = ", ".join(a.get("name", "?") for a in apps) or "(none configured)"
        questions.append(f"Which app is this for? Options: {names}.")

    for open_item in data.get("open_items") or []:
        if open_item.get("number") != number and normalise(open_item.get("title")) == normalise(title):
            questions.append(f"Looks like a duplicate of #{open_item['number']}")
            break

    # A sensor issue is complete as it is: it has no form to fill in.
    for key, question in ([] if sensor else REQUIRED_FIELDS.get(item_type, [])):
        if not fields.get(key):
            questions.append(question)

    tier = pick_tier(config, app, labels_in, title) if app else None
    labels = [f"type:{item_type}"]
    if app:
        labels.append(f"app:{app['name']}")
    if tier is not None:
        labels.append(f"tier:{tier}")

    result = {
        "outputs": {
            "type": item_type,
            "app": app["name"] if app else None,
            "tier": tier,
            "fields": fields,
        },
        "labels": labels,
    }
    if questions:
        result["status"] = "needs_human"
        result["questions"] = questions
        result["summary"] = (
            f"Work item #{number} ({item_type}) needs an answer before it can move on: "
            + " ".join(questions)
        )
    else:
        result["status"] = "success"
        # Per-kind level (apps[].autonomy.kinds, set by the trust ladder, CONTRACTS section 40) wins over the app's mode.
        autonomy = app.get("autonomy") or {}
        kind = KIND_OF_TYPE.get(item_type, item_type)
        mode = (autonomy.get("kinds") or {}).get(kind) or autonomy.get("mode") or "watch"
        if sensor:
            result["outputs"]["source"] = "sensor"
        if sensor and mode not in STARTS_FIX:
            # No `next`: the item stays at intake until a person starts it.
            result["summary"] = f"Waiting for a person to start ({mode} mode)"
        else:
            result["next"] = NEXT_BY_TYPE[item_type]
            result["summary"] = (
                f"Classified #{number} as {item_type} for app {app['name']}, risk tier {tier}. "
                f"Next stage: {result['next']}."
            )

    out_dir = os.environ["OUTPUT_DIR"]
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "result.json"), "w") as f:
        json.dump(result, f, indent=2)


if __name__ == "__main__":
    main()
