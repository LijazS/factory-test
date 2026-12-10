"""Every tool install in engine and CI workflows names an exact version (ISSUES #80).

A job that holds a write token, id-token or attestations must not pull whatever version is newest at run time.
Hashes are not required yet (jsonschema has compiled dependencies); see ISSUES #80.
"""
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[3]
FILES = sorted(ROOT.glob(".github/workflows/*.yml")) + sorted(ROOT.glob("factory-dev/engine/actions/*/action.yml"))
PIP = re.compile(r"pip install\s+(.*)")
NPM = re.compile(r"npm install -g\s+(\S+)")


def unpinned(text):
    bad = []
    for m in PIP.finditer(text):
        for pkg in m.group(1).split():
            pkg = pkg.strip("'\"")
            if pkg.startswith("-") or not pkg:
                continue
            if "==" not in pkg:
                bad.append(pkg)
    for m in NPM.finditer(text):
        pkg = m.group(1)
        if not re.search(r"@\d+\.\d+\.\d+$", pkg):
            bad.append(pkg)
    return bad


class PinnedInstallsTest(unittest.TestCase):
    def test_every_install_is_pinned(self):
        problems = {}
        for f in FILES:
            bad = unpinned(f.read_text(encoding="utf-8"))
            if bad:
                problems[str(f.relative_to(ROOT))] = bad
        self.assertEqual(problems, {})

    def test_detector(self):
        self.assertEqual(unpinned("run: pip install --quiet pyyaml jsonschema==4.26.0"), ["pyyaml"])
        self.assertEqual(unpinned("run: npm install -g @anthropic-ai/claude-code"), ["@anthropic-ai/claude-code"])
        self.assertEqual(unpinned("run: npm install -g @anthropic-ai/claude-code@2.1.337"), [])


if __name__ == "__main__":
    unittest.main()
