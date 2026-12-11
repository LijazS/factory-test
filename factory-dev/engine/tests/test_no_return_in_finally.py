"""No return, break or continue inside a finally block in engine Python.

It silently drops any exception in flight, and Python 3.14 warns about it (PEP 765): the build log of issue #21 showed
the warning from bundles/dev/checks/base_head.py. Write the result after the try statement instead.
"""
import ast
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[3]
SOURCES = sorted(p for p in (ROOT / "factory-dev").rglob("*.py") if "node_modules" not in p.parts)


class NoReturnInFinallyTests(unittest.TestCase):
    def test_sources_found(self):
        self.assertGreaterEqual(len(SOURCES), 20)

    def test_no_jump_out_of_a_finally_block(self):
        bad = []
        for path in SOURCES:
            for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
                if isinstance(node, ast.Try):
                    for stmt in node.finalbody:
                        for inner in ast.walk(stmt):
                            if isinstance(inner, (ast.Return, ast.Break, ast.Continue)):
                                bad.append(f"{path.relative_to(ROOT)}:{inner.lineno}")
        self.assertEqual(bad, [])


if __name__ == "__main__":
    unittest.main()
