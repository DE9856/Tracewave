"""End-to-end tests of the tracer: run a script under it, with a fake VS Code listening on TCP.

Each test runs once per backend available on this interpreter (setprofile always, monitoring on
3.12+). Pick the interpreter with TRACEWAVE_PYTHON when running through `npm run test:py`.
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import tempfile
import textwrap
import threading
import unittest
from typing import Any, Dict, List, Optional, Tuple

PYTHON_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "python"))
TOKEN = "t0ken"
BACKENDS = ["setprofile"] + (["monitoring"] if sys.version_info >= (3, 12) else [])


class FakeExtension:
    """Accepts one connection and collects every NDJSON message."""

    def __init__(self) -> None:
        self._server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._server.bind(("127.0.0.1", 0))
        self._server.listen(1)
        self._server.settimeout(30)
        self.port = self._server.getsockname()[1]
        self.messages: List[Dict[str, Any]] = []
        self._thread = threading.Thread(target=self._accept, daemon=True)
        self._thread.start()

    def _accept(self) -> None:
        try:
            conn, _ = self._server.accept()
        except OSError:
            return
        buffer = b""
        with conn:
            while True:
                chunk = conn.recv(65536)
                if not chunk:
                    break
                buffer += chunk
                *lines, buffer = buffer.split(b"\n")
                self.messages.extend(json.loads(line) for line in lines if line.strip())

    def wait(self) -> List[Dict[str, Any]]:
        self._thread.join(timeout=30)
        self._server.close()
        return self.messages


class Run:
    def __init__(self, result: subprocess.CompletedProcess, messages: List[Dict[str, Any]]) -> None:
        self.code = result.returncode
        self.stdout = result.stdout
        self.stderr = result.stderr
        self.messages = messages
        self.codes = {m["id"]: m for m in messages if m["k"] == "code"}
        self.batches = [m for m in messages if m["k"] == "batch"]

    def name(self, cid: int) -> str:
        return str(self.codes[cid]["name"])

    def replay(self) -> Tuple[Dict[int, List[str]], List[List[str]]]:
        """Rebuilds stacks from the events: final stacks per thread and every stack seen."""
        stacks: Dict[int, List[str]] = {}
        seen: List[List[str]] = []
        for batch in self.batches:
            for _, kind, cid, ident in batch["ev"]:
                stack = stacks.setdefault(ident, [])
                if kind == 0:
                    stack.append(self.name(cid))
                    seen.append(list(stack))
                else:
                    assert stack and stack[-1] == self.name(cid), (stack, self.name(cid))
                    stack.pop()
        return stacks, seen


def write(folder: str, name: str, source: str) -> str:
    path = os.path.join(folder, name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(textwrap.dedent(source))
    return path


def run(
    folder: str,
    args: List[str],
    backend: str,
    port: Optional[int] = None,
    traced: bool = True,
    mode: str = "exact",
) -> Run:
    env = dict(os.environ)
    env["TRACEWAVE_MODE"] = mode
    env["PYTHONPATH"] = PYTHON_DIR
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    env["TRACEWAVE_ROOT"] = folder
    env["TRACEWAVE_TOKEN"] = TOKEN
    env["TRACEWAVE_BACKEND"] = backend
    server = FakeExtension() if traced and port is None else None
    if server is not None:
        env["TRACEWAVE_PORT"] = str(server.port)
    elif port is not None:
        env["TRACEWAVE_PORT"] = str(port)
    command = [sys.executable, "-m", "tracewave_tracer", *args] if traced else [sys.executable, *args]
    result = subprocess.run(
        command, cwd=folder, env=env, capture_output=True, text=True, timeout=60, encoding="utf-8"
    )
    messages = server.wait() if server is not None else []
    return Run(result, messages)


class TracerTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.folder = os.path.realpath(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_same_output_exit_code_and_argv_as_plain_python(self) -> None:
        write(
            self.folder,
            "app.py",
            """
            import sys
            def square(x):
                return x * x
            print([square(i) for i in range(4)], sys.argv[1:], __name__)
            sys.exit(3)
            """,
        )
        plain = run(self.folder, ["app.py", "a", "b"], "auto", traced=False)
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                traced = run(self.folder, ["app.py", "a", "b"], backend)
                self.assertEqual(traced.stdout, plain.stdout)
                self.assertEqual(traced.code, 3)
                self.assertEqual(traced.stderr, "")
                hello = traced.messages[0]
                self.assertEqual(hello["k"], "hello")
                self.assertEqual(hello["token"], TOKEN)
                self.assertEqual(hello["v"], 1)
                self.assertEqual(hello["impl"], backend)
                self.assertEqual(traced.messages[-1], {"k": "bye", "exit": 3})

    def test_nested_calls_and_exact_counts(self) -> None:
        write(
            self.folder,
            "app.py",
            """
            def inner(x):
                return x + 1
            def outer():
                return sum(inner(i) for i in range(5))
            outer()
            """,
        )
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["app.py"], backend)
                final, seen = r.replay()
                self.assertTrue(all(not s for s in final.values()), final)
                self.assertIn(["<module>", "outer", "outer.<locals>.<genexpr>" if sys.version_info >= (3, 11) else "<genexpr>", "inner"], seen)
                counts: Dict[str, int] = {}
                for batch in r.batches:
                    for cid, n in batch["counts"].items():
                        counts[r.name(int(cid))] = counts.get(r.name(int(cid)), 0) + n
                self.assertEqual(counts["inner"], 5)
                self.assertEqual(counts["outer"], 1)
                self.assertEqual(r.batches[-1]["stacks"], {})

    def test_exceptions_generators_and_async_keep_stacks_balanced(self) -> None:
        write(
            self.folder,
            "app.py",
            """
            import asyncio
            def fail():
                raise ValueError("x")
            def catcher():
                try:
                    fail()
                except ValueError:
                    return "caught"
            def gen():
                for i in range(3):
                    yield i
            def consume():
                g = gen()
                next(g)
                try:
                    g.throw(KeyError("k"))
                except KeyError:
                    pass
                return list(gen())
            async def leaf():
                await asyncio.sleep(0)
                return 1
            async def root():
                return await asyncio.gather(leaf(), leaf())
            print(catcher(), consume(), asyncio.run(root()))
            """,
        )
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["app.py"], backend)
                self.assertEqual(r.code, 0, r.stderr)
                self.assertEqual(r.stdout.strip(), "caught [0, 1, 2] [1, 1]")
                final, seen = r.replay()
                self.assertTrue(all(not s for s in final.values()), final)
                self.assertIn(["<module>", "catcher", "fail"], seen)
                self.assertIn(["<module>", "consume", "gen"], seen)
                self.assertTrue(any(s[-1] == "leaf" for s in seen))

    def test_uncaught_exception_exits_1_with_a_clean_traceback(self) -> None:
        write(self.folder, "app.py", "def boom():\n    return 1 / 0\nboom()\n")
        plain = run(self.folder, ["app.py"], "auto", traced=False)
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["app.py"], backend)
                self.assertEqual(r.code, 1)
                self.assertEqual(r.stderr, plain.stderr)
                self.assertNotIn("tracewave_tracer", r.stderr)
                self.assertEqual(r.messages[-1], {"k": "bye", "exit": 1})

    def test_counts_calls_per_thread(self) -> None:
        write(
            self.folder,
            "app.py",
            """
            import threading
            def work(n):
                for _ in range(n):
                    tick()
            def tick():
                pass
            t = threading.Thread(target=work, args=(30,))
            t.start()
            t.join()
            work(5)
            """,
        )
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["app.py"], backend)
                per_thread: Dict[str, int] = {}
                total = 0
                for batch in r.batches:
                    for ident, counts in batch.get("tcounts", {}).items():
                        for cid, n in counts.items():
                            if r.name(int(cid)) == "tick":
                                per_thread[ident] = per_thread.get(ident, 0) + n
                    total += sum(n for cid, n in batch["counts"].items() if r.name(int(cid)) == "tick")
                self.assertEqual(sorted(per_thread.values()), [5, 30])
                self.assertEqual(total, 35)

    def test_reports_functions_left_by_an_exception(self) -> None:
        write(
            self.folder,
            "app.py",
            """
            def parse(s):
                return int(s)
            def safe(s):
                try:
                    return parse(s)
                except ValueError:
                    return 0
            def boom():
                return 1 / 0
            safe("x")
            safe("1")
            boom()
            """,
        )
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["app.py"], backend)
                self.assertEqual(r.code, 1)
                errors: Dict[str, int] = {}
                for batch in r.batches:
                    for cid, n in batch.get("errors", {}).items():
                        errors[r.name(int(cid))] = errors.get(r.name(int(cid)), 0) + n
                self.assertEqual(errors.get("boom"), 1)  # the uncaught one, on every backend
                self.assertNotIn("safe", errors)  # caught the exception
                if backend == "monitoring":
                    self.assertEqual(errors.get("parse"), 1)  # raised, caught by its caller
                exc: Dict[str, List[str]] = {}
                for batch in r.batches:
                    for cid, info in batch.get("exc", {}).items():
                        exc[r.name(int(cid))] = info
                self.assertEqual(exc.get("boom"), ["ZeroDivisionError", "division by zero"])
                if backend == "monitoring":
                    self.assertEqual(
                        exc.get("parse"),
                        ["ValueError", "invalid literal for int() with base 10: 'x'"],
                    )

    def test_times_each_function_total_and_own(self) -> None:
        write(
            self.folder,
            "app.py",
            """
            import time
            def leaf():
                time.sleep(0.05)
            def mid():
                leaf()
                leaf()
            def rec(n):
                if n:
                    rec(n - 1)
                else:
                    time.sleep(0.03)
            mid()
            rec(3)
            """,
        )
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["app.py"], backend)
                self.assertEqual(r.code, 0, r.stderr)
                total: Dict[str, float] = {}
                own: Dict[str, float] = {}
                for batch in r.batches:
                    for cid, (t, o) in batch.get("time", {}).items():
                        name = r.name(int(cid))
                        total[name] = total.get(name, 0.0) + t
                        own[name] = own.get(name, 0.0) + o
                # Sleeps are at least as long as asked; allow generous slack above.
                self.assertGreaterEqual(total["leaf"], 0.099)
                self.assertLess(total["leaf"], 0.5)
                self.assertAlmostEqual(own["leaf"], total["leaf"], delta=0.02)
                self.assertGreaterEqual(total["mid"], total["leaf"])
                self.assertLess(own["mid"], 0.02, "callees' time is not mid's own")
                # Recursion: total counted once, not once per level (4 levels).
                self.assertGreaterEqual(total["rec"], 0.029)
                self.assertLess(total["rec"], 0.2)
                self.assertAlmostEqual(own["rec"], total["rec"], delta=0.02)
                self.assertGreaterEqual(total["<module>"], 0.13)

    def test_sampling_mode_estimates_stacks_calls_and_time(self) -> None:
        write(
            self.folder,
            "app.py",
            """
            import time
            def spin(seconds):
                end = time.perf_counter() + seconds
                while time.perf_counter() < end:
                    pass
            def work():
                spin(0.3)
            def boom():
                raise ValueError("bad input")
            for _ in range(3):
                work()
            print("done")
            boom()
            """,
        )
        r = run(self.folder, ["app.py"], "auto", mode="sample")
        self.assertEqual(r.code, 1, r.stderr)
        self.assertEqual(r.stdout.strip(), "done", "the program runs as usual")
        self.assertIn("ValueError: bad input", r.stderr)
        self.assertNotIn("[tracewave]", r.stderr)
        hello = next(m for m in r.messages if m["k"] == "hello")
        self.assertEqual(hello["impl"], "sampling")
        stacks = [
            [r.name(c) for c in s] for b in r.batches for s in b["stacks"].values()
        ]
        self.assertIn(["<module>", "work", "spin"], stacks)
        counts: Dict[str, int] = {}
        own: Dict[str, float] = {}
        total: Dict[str, float] = {}
        errors: Dict[str, int] = {}
        for batch in r.batches:
            self.assertEqual(batch["ev"], [], "no per-call events while sampling")
            for cid, n in batch["counts"].items():
                counts[r.name(int(cid))] = counts.get(r.name(int(cid)), 0) + n
            for cid, (t, o) in batch.get("time", {}).items():
                total[r.name(int(cid))] = total.get(r.name(int(cid)), 0.0) + t
                own[r.name(int(cid))] = own.get(r.name(int(cid)), 0.0) + o
            for cid, n in batch["errors"].items():
                errors[r.name(int(cid))] = n
        # Three calls of work. Back-to-back calls can reuse a frame's address between two
        # samples and look like one, so sampled counts are a lower bound.
        self.assertIn(counts.get("work"), (1, 2, 3), counts)
        self.assertEqual(counts.get("<module>"), 1, counts)
        self.assertGreater(own["spin"], 0.6)
        self.assertLess(own["spin"], 1.5)
        self.assertLess(own.get("work", 0.0), 0.1, "time in spin is not work's own")
        self.assertGreaterEqual(total["work"], own["spin"] - 0.05)
        # Uncaught exceptions are still reported where they happened.
        self.assertEqual(errors.get("boom"), 1)

    def test_counts_mode_exact_calls_with_sampled_stacks_and_time(self) -> None:
        write(
            self.folder,
            "app.py",
            """
            import time
            def tiny(i):
                return i + 1
            def spin(seconds):
                end = time.perf_counter() + seconds
                while time.perf_counter() < end:
                    pass
            def work():
                spin(0.25)
            def inner():
                raise KeyError("k")
            def caught():
                try:
                    inner()
                except KeyError:
                    pass
            def boom():
                raise ValueError("bad input")
            for i in range(1000):
                tiny(i)
            for _ in range(3):
                work()
            caught()
            print("done")
            boom()
            """,
        )
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["app.py"], backend, mode="counts")
                self.assertEqual(r.code, 1, r.stderr)
                self.assertEqual(r.stdout.strip(), "done")
                self.assertIn("ValueError: bad input", r.stderr)
                self.assertNotIn("[tracewave]", r.stderr)
                hello = next(m for m in r.messages if m["k"] == "hello")
                self.assertTrue(hello["impl"].startswith("counts"), hello["impl"])
                counts: Dict[str, int] = {}
                own: Dict[str, float] = {}
                errors: Dict[str, int] = {}
                stacks = []
                for batch in r.batches:
                    self.assertEqual(batch["ev"], [])
                    stacks += [[r.name(c) for c in s] for s in batch["stacks"].values()]
                    for cid, n in batch["counts"].items():
                        counts[r.name(int(cid))] = counts.get(r.name(int(cid)), 0) + n
                    for cid, (_, o) in batch.get("time", {}).items():
                        own[r.name(int(cid))] = own.get(r.name(int(cid)), 0.0) + o
                    for cid, n in batch["errors"].items():
                        errors[r.name(int(cid))] = errors.get(r.name(int(cid)), 0) + n
                # Exact counts, even for calls far shorter than a sample.
                self.assertEqual(counts["tiny"], 1000)
                self.assertEqual(counts["work"], 3)
                self.assertEqual(counts["spin"], 3)
                self.assertIn(["<module>", "work", "spin"], stacks)
                self.assertGreater(own["spin"], 0.5)
                self.assertLess(own["spin"], 1.3)
                self.assertEqual(errors.get("boom"), 1, errors)
                # An exception that leaves a function and is caught by its caller: seen where
                # every unwound frame is reported (sys.monitoring), like in exact mode.
                if backend == "monitoring":
                    self.assertEqual(errors.get("inner"), 1, errors)
                self.assertIsNone(errors.get("caught"), "it handled the exception itself")

    def test_sys_exit_with_a_message(self) -> None:
        write(self.folder, "app.py", "import sys\nsys.exit('bad input')\n")
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["app.py"], backend)
                self.assertEqual(r.code, 1)
                self.assertEqual(r.stderr.strip(), "bad input")

    def test_threads_get_their_own_stacks(self) -> None:
        write(
            self.folder,
            "app.py",
            """
            import threading
            both = threading.Barrier(2)  # a finished thread's ident can be reused (Linux does)
            def work(n):
                return sum(range(n))
            def worker():
                both.wait(10)
                work(10)
                both.wait(10)
            threads = [threading.Thread(target=worker, name=f"w{i}") for i in range(2)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
            """,
        )
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["app.py"], backend)
                final, seen = r.replay()
                idents = {ident for b in r.batches for _, kind, cid, ident in b["ev"] if r.name(cid) == "work"}
                self.assertEqual(len(idents), 2)
                self.assertIn(["worker", "work"], seen)
                self.assertTrue(all(not s for s in final.values()), final)

    def test_a_reused_thread_ident_gets_the_new_name(self) -> None:
        write(
            self.folder,
            "app.py",
            """
            import threading, time
            def work():
                time.sleep(0.4)
            for name in ("first", "second"):
                t = threading.Thread(target=work, name=name)
                t.start()
                t.join()
            """,
        )
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["app.py"], backend)
                names = [m["name"] for m in r.messages if m["k"] == "thread"]
                self.assertEqual([n for n in names if n != "MainThread"], ["first", "second"])

    def test_only_project_files_are_traced(self) -> None:
        os.makedirs(os.path.join(self.folder, ".venv", "lib"))
        write(self.folder, ".venv/lib/vendored.py", "def helper():\n    return 1\n")
        write(
            self.folder,
            "app.py",
            """
            import json, sys, os
            sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".venv", "lib"))
            import vendored
            def main():
                return json.dumps({"a": vendored.helper()})
            main()
            """,
        )
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["app.py"], backend)
                files = {os.path.normcase(os.path.realpath(c["file"])) for c in r.codes.values()}
                self.assertEqual(files, {os.path.normcase(os.path.join(self.folder, "app.py"))})
                self.assertEqual({c["name"] for c in r.codes.values()}, {"<module>", "main"})

    def test_runs_a_module_with_dash_m(self) -> None:
        write(self.folder, "pkg/__init__.py", "")
        write(self.folder, "pkg/tool.py", "import sys\ndef run():\n    print('tool', sys.argv[1:])\nrun()\n")
        plain = run(self.folder, ["-m", "pkg.tool", "x"], "auto", traced=False)
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["-m", "pkg.tool", "x"], backend)
                self.assertEqual(r.code, 0, r.stderr)
                self.assertEqual(r.stdout, plain.stdout)
                self.assertIn("run", {c["name"] for c in r.codes.values()})

    def test_samples_the_running_line(self) -> None:
        write(
            self.folder,
            "app.py",
            """
            import time
            def slow():
                time.sleep(0.3)
            slow()
            """,
        )
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["app.py"], backend)
                sampled = {tuple(v) for b in r.batches for v in b["lines"].values()}
                slow_id = next(cid for cid, c in r.codes.items() if c["name"] == "slow")
                self.assertIn((slow_id, 4), sampled)

    def test_caps_events_but_keeps_counts_exact(self) -> None:
        write(
            self.folder,
            "app.py",
            """
            def tick():
                return 1
            def main():
                return sum(tick() for _ in range(20000))
            main()
            """,
        )
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["app.py"], backend)
                self.assertTrue(all(len(b["ev"]) <= 2000 for b in r.batches))
                self.assertGreater(sum(b["dropped"] for b in r.batches), 0)
                tick = next(cid for cid, c in r.codes.items() if c["name"] == "tick")
                total = sum(b["counts"].get(str(tick), 0) for b in r.batches)
                self.assertEqual(total, 20000)

    def test_runs_untraced_when_vs_code_is_unreachable(self) -> None:
        write(self.folder, "app.py", "print('still runs')\nraise SystemExit(4)\n")
        closed = socket.socket()
        closed.bind(("127.0.0.1", 0))
        port = closed.getsockname()[1]
        closed.close()  # nothing listens here now
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                r = run(self.folder, ["app.py"], backend, port=port)
                self.assertEqual(r.stdout, "still runs\n")
                self.assertEqual(r.code, 4)
                self.assertIn("[tracewave] could not connect", r.stderr)


if __name__ == "__main__":
    unittest.main()
