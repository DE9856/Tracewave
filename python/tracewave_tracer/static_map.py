"""Built-in static map of Python files (standard library `ast`), for when no language server
answers: VSCodium (no Pylance), a broken or missing Python extension.

    python -m tracewave_tracer.static_map < {"root": "/abs/project", "files": ["pkg/a.py", ...]}

Prints {"files": [{"path", "functions": [{"qualname", "range"}], "calls": [...]}], "errors": [...]}
in the same shape as the language-server mapper's records (src/core/static-graph.ts): paths are
POSIX and relative to root, lines 0-based, qualnames like `Class.method` and `outer.inner`.

Calls are resolved by name, not by type: local and module functions, imports (absolute and
relative), `self.method()` through the class and its project base classes, `module.func()`,
`Class.method()`, and `obj.method()` when exactly one project method has that name. Anything
else (dynamic dispatch, ambiguous names) is left out: the map shows fewer edges, never wrong
files. A class call points at the class, which the graph builder maps to its `__init__`.
"""

from __future__ import annotations

import ast
import json
import os
import sys
import tokenize
from typing import Any, Dict, List, Optional, Set, Tuple

# (module info, qualname) of a definition.
Target = Tuple["ModuleInfo", str]


class Definition:
    __slots__ = ("qualname", "kind", "line", "first", "last", "node", "parent_class", "bases")

    def __init__(self, qualname: str, kind: str, node: Any, parent_class: Optional[str]) -> None:
        self.qualname = qualname
        self.kind = kind  # "function" or "class"
        self.node = node
        self.line = node.lineno - 1  # the `def`/`class` line
        decorators = [d.lineno for d in getattr(node, "decorator_list", [])]
        self.first = min([node.lineno] + decorators) - 1
        self.last = (getattr(node, "end_lineno", None) or node.lineno) - 1
        self.parent_class = parent_class  # qualname of the class a method belongs to
        self.bases: List[ast.expr] = list(node.bases) if isinstance(node, ast.ClassDef) else []


class ModuleInfo:
    def __init__(self, path: str, module: str, is_package: bool, tree: ast.Module) -> None:
        self.path = path
        self.module = module
        self.is_package = is_package
        self.tree = tree
        self.defs: Dict[str, Definition] = {}
        # Local name -> ("module", "pkg.mod") or ("symbol", "pkg.mod", "name").
        self.imports: Dict[str, Tuple[str, ...]] = {}


def module_name(path: str) -> Tuple[str, bool]:
    parts = path[:-3].split("/") if path.endswith(".py") else path.split("/")
    if parts and parts[-1] == "__init__":
        return ".".join(parts[:-1]), True
    return ".".join(parts), False


def parse(root: str, path: str) -> ModuleInfo:
    with tokenize.open(os.path.join(root, *path.split("/"))) as f:
        source = f.read()
    tree = ast.parse(source, filename=path)
    module, is_package = module_name(path)
    info = ModuleInfo(path, module, is_package, tree)
    _collect(info, tree.body, "", None)
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.asname:
                    info.imports[alias.asname] = ("module", alias.name)
                else:
                    top = alias.name.split(".")[0]
                    info.imports[top] = ("module", top)
        elif isinstance(node, ast.ImportFrom):
            base = _absolute(info, node.module, node.level)
            if base is None:
                continue
            for alias in node.names:
                if alias.name == "*":
                    continue
                local = alias.asname or alias.name
                info.imports[local] = ("symbol", base, alias.name)
    return info


def _absolute(info: ModuleInfo, module: Optional[str], level: int) -> Optional[str]:
    if level == 0:
        return module
    package = info.module.split(".") if info.is_package else info.module.split(".")[:-1]
    if level - 1 > len(package):
        return None
    base = package[: len(package) - (level - 1)]
    if module:
        base = base + module.split(".")
    return ".".join(base)


def _collect(info: ModuleInfo, body: List[ast.stmt], prefix: str, parent_class: Optional[str]) -> None:
    for node in body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            qualname = prefix + node.name
            info.defs.setdefault(qualname, Definition(qualname, "function", node, parent_class))
            _collect(info, node.body, qualname + ".", None)
        elif isinstance(node, ast.ClassDef):
            qualname = prefix + node.name
            info.defs.setdefault(qualname, Definition(qualname, "class", node, parent_class))
            _collect(info, node.body, qualname + ".", qualname)
        else:
            # Definitions inside if/try/with/for blocks at the same level.
            for field in ("body", "orelse", "finalbody", "handlers"):
                inner = getattr(node, field, None)
                if isinstance(inner, list) and inner and isinstance(inner[0], (ast.stmt, ast.excepthandler)):
                    for item in inner:
                        if isinstance(item, ast.excepthandler):
                            _collect(info, item.body, prefix, parent_class)
                    stmts = [s for s in inner if isinstance(s, ast.stmt)]
                    _collect(info, stmts, prefix, parent_class)


class Resolver:
    def __init__(self, modules: Dict[str, ModuleInfo]) -> None:
        self.modules = modules
        # Short method name -> every project method with it (for `obj.method()`).
        self.methods: Dict[str, List[Target]] = {}
        for info in modules.values():
            for d in info.defs.values():
                if d.kind == "function" and d.parent_class is not None:
                    short = d.qualname.rsplit(".", 1)[-1]
                    self.methods.setdefault(short, []).append((info, d.qualname))

    def symbol(self, module: str, name: str, depth: int = 0) -> Optional[Target]:
        """`name` as defined in (or re-exported by) project module `module`."""
        info = self.modules.get(module)
        if info is None or depth > 3:
            return None  # not a project module (stdlib, site-packages) or an import cycle
        if name in info.defs:
            return info, name
        imported = info.imports.get(name)
        if imported and imported[0] == "symbol":
            return self.symbol(imported[1], imported[2], depth + 1)
        return None

    def module_of(self, info: ModuleInfo, expr: ast.expr) -> Optional[str]:
        """The project module an expression names (`mod`, `pkg.mod`), if any."""
        if isinstance(expr, ast.Name):
            imported = info.imports.get(expr.id)
            if imported is None:
                return None
            if imported[0] == "module":
                return imported[1]
            candidate = f"{imported[1]}.{imported[2]}"  # from pkg import mod
            return candidate if candidate in self.modules else None
        if isinstance(expr, ast.Attribute):
            parent = self.module_of(info, expr.value)
            if parent is not None and f"{parent}.{expr.attr}" in self.modules:
                return f"{parent}.{expr.attr}"
        return None

    def name(self, info: ModuleInfo, scope: str, name: str) -> Optional[Target]:
        """A bare name seen inside function `scope`: nested, module-level, then imported."""
        parts = scope.split(".")
        for i in range(len(parts), 0, -1):
            prefix = ".".join(parts[:i])
            candidate = f"{prefix}.{name}"
            d = info.defs.get(candidate)
            # Methods aren't visible as bare names inside their class's other methods.
            if d is not None and d.parent_class is None:
                return info, candidate
        if name in info.defs:
            return info, name
        imported = info.imports.get(name)
        if imported and imported[0] == "symbol":
            return self.symbol(imported[1], imported[2])
        return None

    def method(self, target: Target, attr: str, depth: int = 0) -> Optional[Target]:
        """`attr` on class `target` or on one of its project base classes."""
        info, cls = target
        if f"{cls}.{attr}" in info.defs:
            return info, f"{cls}.{attr}"
        if depth > 5:
            return None
        for base in info.defs[cls].bases:
            base_target = self.expression(info, cls, base)
            if base_target and base_target[0].defs[base_target[1]].kind == "class":
                found = self.method(base_target, attr, depth + 1)
                if found:
                    return found
        return None

    def expression(self, info: ModuleInfo, scope: str, expr: ast.expr) -> Optional[Target]:
        if isinstance(expr, ast.Name):
            return self.name(info, scope, expr.id)
        if isinstance(expr, ast.Attribute):
            value = expr.value
            # self.method() / cls.method() inside a method.
            if isinstance(value, ast.Name) and value.id in ("self", "cls"):
                owner = self._class_of(info, scope)
                if owner is not None:
                    found = self.method((info, owner), expr.attr)
                    if found:
                        return found
            module = self.module_of(info, value)
            if module is not None:
                return self.symbol(module, expr.attr)
            base = self.expression(info, scope, value) if isinstance(value, (ast.Name, ast.Attribute)) else None
            if base is not None and base[0].defs[base[1]].kind == "class":
                return self.method(base, expr.attr)
            # obj.method(): only when the name is unique among project methods.
            candidates = self.methods.get(expr.attr, [])
            if len(candidates) == 1:
                return candidates[0]
        return None

    @staticmethod
    def _class_of(info: ModuleInfo, scope: str) -> Optional[str]:
        d = info.defs.get(scope)
        while d is not None:
            if d.parent_class is not None:
                return d.parent_class
            if "." not in d.qualname:
                return None
            d = info.defs.get(d.qualname.rsplit(".", 1)[0])
        return None


class _Calls(ast.NodeVisitor):
    """Calls made directly in one function body (nested functions and classes are separate)."""

    def __init__(self) -> None:
        self.calls: List[ast.Call] = []

    def visit_Call(self, node: ast.Call) -> None:
        self.calls.append(node)
        self.generic_visit(node)

    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        for d in node.decorator_list:
            self.visit(d)
        for d in node.args.defaults + node.args.kw_defaults:
            if d is not None:
                self.visit(d)

    visit_AsyncFunctionDef = visit_FunctionDef  # type: ignore[assignment]

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        for d in node.decorator_list + node.bases:
            self.visit(d)

    def visit_Lambda(self, node: ast.Lambda) -> None:
        self.generic_visit(node)  # a lambda's calls belong to the enclosing function


def build(root: str, paths: List[str]) -> Dict[str, Any]:
    modules: Dict[str, ModuleInfo] = {}
    errors: List[Dict[str, str]] = []
    for path in paths:
        try:
            info = parse(root, path)
        except (SyntaxError, ValueError, OSError, UnicodeDecodeError) as error:
            errors.append({"path": path, "error": f"{type(error).__name__}: {error}"})
            continue
        modules.setdefault(info.module, info)
    resolver = Resolver(modules)

    files: List[Dict[str, Any]] = []
    for info in sorted(modules.values(), key=lambda m: m.path):
        functions: List[Dict[str, Any]] = []
        calls: Dict[Tuple[str, str, int, str], int] = {}
        for d in info.defs.values():
            if d.kind != "function":
                continue
            functions.append({"qualname": d.qualname, "range": [d.first, d.last]})
            visitor = _Calls()
            for stmt in d.node.body:
                visitor.visit(stmt)
            for call in visitor.calls:
                target = resolver.expression(info, d.qualname, call.func)
                if target is None:
                    continue
                target_info, qualname = target
                definition = target_info.defs[qualname]
                key = (d.qualname, target_info.path, definition.line, qualname)
                calls[key] = calls.get(key, 0) + 1
        files.append(
            {
                "path": info.path,
                "functions": sorted(functions, key=lambda f: f["range"][0]),
                "calls": [
                    {"from": f, "toPath": p, "toLine": line, "toName": name, "count": n}
                    for (f, p, line, name), n in sorted(calls.items())
                ],
            }
        )
    return {"files": files, "errors": errors}


def main() -> int:
    try:
        request = json.load(sys.stdin)
        root = str(request["root"])
        paths = [str(p) for p in request["files"]]
    except (ValueError, KeyError, TypeError) as error:
        print(f"bad request: {error}", file=sys.stderr)
        return 2
    sys.setrecursionlimit(max(sys.getrecursionlimit(), 10000))  # deeply nested expressions
    json.dump(build(root, paths), sys.stdout, separators=(",", ":"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
