#!/usr/bin/env python3
"""Print the GitHub token permissions each engine workflow job requests.

Reads .github/workflows/engine-*.yml (stdlib + PyYAML). Re-runnable.
  python3 permissions_table.py                 print a Markdown table
  python3 permissions_table.py --write FILE    replace the block between the
      <!-- permissions-table:start --> and <!-- permissions-table:end --> markers in FILE
  python3 permissions_table.py --root DIR      repo root (default: found from this file)
The "stopped" job of each workflow (Stop the line notice) is checked to have no permissions and left out of the table.
Jobs with no permissions block are flagged "NOT SET" (they would inherit the repo default).
"""
import argparse, glob, os, re, sys
import yaml

START, END = "<!-- permissions-table:start -->", "<!-- permissions-table:end -->"


def fmt(p):
    if p is None:
        return "NOT SET"
    if p == {} or p == "":
        return "none"
    if isinstance(p, str):
        return p  # read-all / write-all
    return ", ".join(f"{k}: {v}" for k, v in p.items())


def identity_needs(job):
    out, uses_identity = [], False
    for step in job.get("steps", []) or []:
        u = str(step.get("uses", ""))
        if u.endswith("actions/identity") or "/identity" in u:
            uses_identity = True
            n = (step.get("with") or {}).get("needs")
            if n:
                out.append(str(n))
    text = ", ".join(out)
    if "${{" in text:  # expression: report the literal need names found in it
        names = sorted(set(re.findall(r"'([a-z-]+)'", text)) - {"true", "false"})
        text = ("depends on run: " + ", ".join(names)) if names else "set at run time"
    return uses_identity, text


def build(root):
    files = sorted(glob.glob(os.path.join(root, ".github", "workflows", "engine-*.yml")))
    rows, unset, writers = [], [], 0
    for f in files:
        d = yaml.safe_load(open(f, encoding="utf-8"))
        top = d.get("permissions")
        name = os.path.basename(f)
        for jid, job in (d.get("jobs") or {}).items():
            if jid == "stopped":  # Stop-the-line notice job: permissions {} in every workflow
                if job.get("permissions") not in ({}, None):
                    unset.append(f"{name}:stopped (not empty)")
                continue
            perm = job.get("permissions", top)
            ident, needs = identity_needs(job)
            if perm is None:
                unset.append(f"{name}:{jid}")
            if isinstance(perm, dict) and any(v == "write" for v in perm.values()):
                writers += 1
            rows.append((name, jid, fmt(perm), "yes" if ident else "", needs))
    lines = ["| Workflow | Job | Token permissions requested | Identity step | Needs client identity |",
             "|---|---|---|---|---|"]
    for r in rows:
        lines.append("| " + " | ".join(c if c else "-" for c in r) + " |")
    summary = (f"{len(files)} workflows, {len(rows)} jobs; {writers} jobs request at least one `write` "
               f"permission; {len(unset)} jobs have no permissions block"
               + (f" ({', '.join(unset)})" if unset else "") + ".")
    return "\n".join(lines), summary


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=os.path.abspath(os.path.join(here, "..", "..", "..")))
    ap.add_argument("--write")
    a = ap.parse_args()
    table, summary = build(a.root)
    block = f"{START}\n{summary}\n\n{table}\n{END}"
    if not a.write:
        print(block)
        return 0
    text = open(a.write, encoding="utf-8").read()
    if START not in text or END not in text:
        sys.exit(f"markers not found in {a.write}")
    pre, rest = text.split(START, 1)
    post = rest.split(END, 1)[1]
    open(a.write, "w", encoding="utf-8").write(pre + block + post)
    print("updated", a.write)
    return 0


if __name__ == "__main__":
    sys.exit(main())
