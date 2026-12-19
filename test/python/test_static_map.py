"""Tests of the built-in (ast) static mapper."""

from __future__ import annotations

import os
import tempfile
import textwrap
import unittest
from typing import Dict, List, Set, Tuple

from tracewave_tracer.static_map import build

FIXTURES = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "fixtures"))


def summary(result: dict) -> Tuple[Dict[str, List[str]], Set[Tuple[str, str]]]:
    """Functions per file, and calls as ('file::from', 'file::toName')."""
    functions = {f["path"]: [fn["qualname"] for fn in f["functions"]] for f in result["files"]}
    calls = {
        (f"{f['path']}::{c['from']}", f"{c['toPath']}::{c['toName']}")
        for f in result["files"]
        for c in f["calls"]
    }
    return functions, calls


class StaticMapTest(unittest.TestCase):
    def test_py_basic_matches_the_hand_written_graph(self) -> None:
        root = os.path.join(FIXTURES, "py-basic")
        files = ["main.py", "shop/__init__.py", "shop/orders.py", "shop/pricing.py", "shop/report.py"]
        result = build(root, files)
        self.assertEqual(result["errors"], [])
        functions, calls = summary(result)
        self.assertEqual(functions["shop/report.py"], ["Formatter.__init__", "Formatter.money", "Formatter.row", "summarize", "print_report"])
        ranges = {fn["qualname"]: fn["range"] for f in result["files"] for fn in f["functions"]}
        self.assertEqual(ranges["Order.subtotal"], [14, 15])
        self.assertEqual(ranges["print_report"], [25, 29])
        self.assertEqual(
            calls,
            {
                ("main.py::main", "shop/orders.py::load_orders"),
                ("main.py::main", "shop/report.py::summarize"),
                ("main.py::main", "shop/report.py::print_report"),
                ("shop/orders.py::load_orders", "shop/orders.py::parse_line"),
                ("shop/orders.py::parse_line", "shop/orders.py::Order"),  # class: graph maps to __init__
                ("shop/pricing.py::total", "shop/orders.py::Order.subtotal"),  # unique method name
                ("shop/pricing.py::total", "shop/pricing.py::apply_discount"),
                ("shop/pricing.py::total", "shop/pricing.py::tax"),
                ("shop/report.py::Formatter.row", "shop/report.py::Formatter.money"),  # self.money()
                ("shop/report.py::print_report", "shop/report.py::Formatter"),
                ("shop/report.py::print_report", "shop/report.py::Formatter.row"),
                ("shop/report.py::summarize", "shop/pricing.py::total"),
            },
        )
        row = next(c for f in result["files"] for c in f["calls"] if c["toName"] == "Formatter.row")
        self.assertEqual(row["count"], 2)

    def test_imports_classes_nesting_and_ambiguity(self) -> None:
        sources = {
            "app/__init__.py": "",
            "app/base.py": """
                class Base:
                    def save(self):
                        return 1
                class Other:
                    def run(self):
                        return 2
                class Again:
                    def run(self):
                        return 3
            """,
            "app/util.py": """
                def helper():
                    return 0
            """,
            "app/main.py": """
                import app.util as u
                from . import util
                from .base import Base

                class Model(Base):
                    @staticmethod
                    def make():
                        return Model()

                    def store(self):
                        return self.save()

                def outer(thing):
                    def inner():
                        return u.helper()
                    util.helper()
                    Model.make()
                    thing.run()
                    return inner()
            """,
            "app/broken.py": "def oops(:\n",
        }
        with tempfile.TemporaryDirectory() as root:
            for path, text in sources.items():
                full = os.path.join(root, *path.split("/"))
                os.makedirs(os.path.dirname(full), exist_ok=True)
                with open(full, "w", encoding="utf-8") as f:
                    f.write(textwrap.dedent(text))
            result = build(root, list(sources))
            self.assertEqual([e["path"] for e in result["errors"]], ["app/broken.py"])
            functions, calls = summary(result)
            self.assertEqual(functions["app/main.py"], ["Model.make", "Model.store", "outer", "outer.inner"])
            ranges = {fn["qualname"]: fn["range"] for f in result["files"] for fn in f["functions"]}
            self.assertEqual(ranges["Model.make"][0], 6)  # the decorator line, not the def (7)
            self.assertEqual(
                calls,
                {
                    ("app/main.py::Model.make", "app/main.py::Model"),
                    ("app/main.py::Model.store", "app/base.py::Base.save"),  # through the base class
                    ("app/main.py::outer.inner", "app/util.py::helper"),  # module alias
                    ("app/main.py::outer", "app/util.py::helper"),  # from . import module
                    ("app/main.py::outer", "app/main.py::Model.make"),  # Class.method()
                    ("app/main.py::outer", "app/main.py::outer.inner"),  # nested function
                    # thing.run() is left out: two project methods are called `run`.
                },
            )


if __name__ == "__main__":
    unittest.main()
