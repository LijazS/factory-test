#!/usr/bin/env python3
"""Print the CHANGELOG.md section for a version (the release notes).

    python3 factory-dev/scripts/release_notes.py v1.4.0 [CHANGELOG.md]

The section starts at a heading like `## [1.4.0] - 2026-12-10` (or `## v1.4.0`) and ends at the next `## ` heading.
Exits with an error when the section is missing or empty, so a release cannot go out without notes.
"""
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]


def section(changelog, version):
    """The body of the section for `version` ('v1.4.0' or '1.4.0'), or None when there is none."""
    wanted = version.strip().lstrip("v")
    out, inside = [], False
    for line in changelog.splitlines():
        if line.startswith("## "):
            if inside:
                break
            m = re.match(r"##\s+\[?v?([\w.+-]+?)\]?(?:\s|$)", line)
            inside = bool(m) and m[1] == wanted
            continue
        if inside:
            out.append(line)
    body = "\n".join(out).strip()
    return body if inside and body else None


def main(argv):
    if not argv or len(argv) > 2:
        print(__doc__.strip().split("\n")[0], file=sys.stderr)
        return 2
    path = Path(argv[1]) if len(argv) > 1 else REPO / "CHANGELOG.md"
    body = section(path.read_text(encoding="utf-8"), argv[0])
    if body is None:
        print(f"release_notes: no non-empty section for {argv[0]} in {path}", file=sys.stderr)
        return 1
    print(body)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
