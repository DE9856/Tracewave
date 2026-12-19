"""Which source files belong to the user's project (and so are traced)."""

from __future__ import annotations

import os
import sys

# Folder names that hold installed or generated code even inside the project.
_SKIPPED_PARTS = frozenset(
    {
        "site-packages",
        "dist-packages",
        ".venv",
        "venv",
        ".tox",
        ".nox",
        "__pypackages__",
        "node_modules",
    }
)

_PACKAGE_DIR = os.path.normcase(os.path.dirname(os.path.realpath(__file__)))


def _norm(path: str) -> str:
    return os.path.normcase(os.path.realpath(path))


class ProjectFilter:
    """Decides per file name; the answer is cached, so each file is checked once."""

    def __init__(self, root: str) -> None:
        self.root = _norm(root)
        self._prefix = self.root.rstrip(os.sep) + os.sep
        # An interpreter (virtual environment) inside the project is not project code.
        self._excluded = tuple(
            p.rstrip(os.sep) + os.sep
            for p in {_norm(sys.prefix), _norm(sys.exec_prefix), _norm(sys.base_prefix)}
            if p.startswith(self._prefix)
        ) + (_PACKAGE_DIR + os.sep,)
        self._cache: dict[str, bool] = {}

    def __call__(self, filename: str) -> bool:
        cached = self._cache.get(filename)
        if cached is None:
            cached = self._cache[filename] = self._check(filename)
        return cached

    def _check(self, filename: str) -> bool:
        if not filename or filename.startswith("<"):
            return False  # <string>, <frozen ...>, <stdin>
        try:
            path = _norm(filename)
        except (OSError, ValueError):
            return False
        if not path.startswith(self._prefix) or path.startswith(self._excluded):
            return False
        relative = path[len(self._prefix) :]
        return not any(part in _SKIPPED_PARTS for part in relative.split(os.sep))
