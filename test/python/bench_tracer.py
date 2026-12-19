"""Measures tracer overhead on test/fixtures/py-bench (not a unit test: run `npm run bench:py`)."""

from __future__ import annotations

import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from test_tracer import BACKENDS, FakeExtension, PYTHON_DIR, TOKEN  # noqa: E402

BENCH_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "fixtures", "py-bench"))
RUNS = 3


def timed(args: list[str], env: dict[str, str]) -> float:
    best = float("inf")
    for _ in range(RUNS):
        server = FakeExtension() if "tracewave_tracer" in args else None
        if server is not None:
            env = {**env, "TRACEWAVE_PORT": str(server.port)}
        start = time.perf_counter()
        subprocess.run([sys.executable, *args], cwd=BENCH_DIR, env=env, check=True, capture_output=True)
        best = min(best, time.perf_counter() - start)
        if server is not None:
            server.wait()
    return best


def main() -> None:
    env = {**os.environ, "PYTHONPATH": PYTHON_DIR, "TRACEWAVE_ROOT": BENCH_DIR, "TRACEWAVE_TOKEN": TOKEN}
    print(f"Python {sys.version.split()[0]}, best of {RUNS} (includes interpreter start-up)")
    for workload in ("calls", "stdlib"):
        plain = timed(["bench.py", workload], env)
        line = f"  {workload:<7} plain {plain:6.2f}s"
        for backend in BACKENDS:
            traced = timed(["-m", "tracewave_tracer", "bench.py", workload], {**env, "TRACEWAVE_BACKEND": backend})
            line += f" | {backend} {traced:6.2f}s ({traced / plain:4.2f}x)"
        print(line)


if __name__ == "__main__":
    main()
