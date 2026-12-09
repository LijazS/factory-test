"""The mapping report: every construct found in the GitLab pipeline, with a status. Nothing is dropped silently."""

MAPPED, APPROXIMATED, UNMAPPED = "mapped", "approximated", "unmapped"
STATUSES = (MAPPED, APPROXIMATED, UNMAPPED)


class Report:
    def __init__(self):
        self.items = []
        self.jobs = []
        self.actions = {}      # uses -> pinned (bool)
        self.source_files = []
        self.generated = []

    def add(self, scope, construct, status, source="", note="", question="", target=""):
        """Record one construct. An unmapped item always carries a question for a person."""
        assert status in STATUSES, status
        if status == UNMAPPED and not question:
            question = f"{construct} ({scope}) has no automatic mapping. What should replace it in GitHub Actions?"
        item = {"id": f"I{len(self.items) + 1:03d}", "scope": scope, "construct": construct, "status": status,
                "source": str(source)[:200], "note": note, "question": question, "target": target}
        self.items.append(item)
        return item["id"]

    def counts(self, items=None):
        items = self.items if items is None else items
        return {s: sum(1 for i in items if i["status"] == s) for s in STATUSES}

    def questions(self):
        return [{"id": f"Q{n}", "item": i["id"], "text": i["question"]}
                for n, i in enumerate((i for i in self.items if i["question"]), 1)]


def merge_resolutions(report, resolutions):
    """Return report items with `resolved` / `resolution` filled from migration-resolutions.json entries."""
    by_id = {r["item"]: r for r in resolutions or [] if isinstance(r, dict) and "item" in r}
    out = []
    for item in report["items"]:
        r = by_id.get(item["id"])
        merged = dict(item)
        merged["resolved"] = bool(r and r.get("resolved") is True)
        merged["resolution"] = (r or {}).get("resolution", "")
        if r and r.get("question"):
            merged["question"] = r["question"]
        out.append(merged)
    return out


def open_items(items):
    """Items a person still has to look at: approximated or unmapped, with a question, and not resolved.
    An approximated item without a question is only a note."""
    return [i for i in items if i["status"] != MAPPED and i.get("question") and not i.get("resolved")]
