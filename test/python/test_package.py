"""Placeholder tracer tests: the bundled package imports from python/ and is stdlib-only."""

from __future__ import annotations

import ast
import pathlib
import re
import sys
import unittest

import tracewave_tracer

PACKAGE_DIR = pathlib.Path(tracewave_tracer.__file__).resolve().parent


class PackageTest(unittest.TestCase):
    def test_version_and_protocol(self) -> None:
        self.assertRegex(tracewave_tracer.__version__, r"^\d+\.\d+\.\d+$")
        self.assertEqual(tracewave_tracer.PROTOCOL_VERSION, 1)

    def test_imports_are_stdlib_only(self) -> None:
        stdlib = set(sys.stdlib_module_names) if hasattr(sys, "stdlib_module_names") else None
        if stdlib is None:
            self.skipTest("sys.stdlib_module_names needs Python 3.10+")
        for path in PACKAGE_DIR.rglob("*.py"):
            tree = ast.parse(path.read_text(encoding="utf-8"))
            for node in ast.walk(tree):
                names: list[str] = []
                if isinstance(node, ast.Import):
                    names = [a.name for a in node.names]
                elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                    names = [node.module]
                for name in names:
                    top = re.split(r"\.", name)[0]
                    allowed = top in stdlib or top == "tracewave_tracer"
                    self.assertTrue(allowed, f"{path.name} imports non-stdlib module {name!r}")


if __name__ == "__main__":
    unittest.main()
