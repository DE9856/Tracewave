"""Tracer overhead benchmark: `python bench.py calls` or `python bench.py stdlib`."""

import json
import re
import sys


def fib(n):
    return n if n < 2 else fib(n - 1) + fib(n - 2)


def project_calls():
    # A tight loop of project calls: the tracer's worst case.
    return fib(27)


def stdlib_heavy():
    # Mostly time in the standard library, with few project calls.
    words = re.compile(r"\w+")
    total = 0
    for i in range(20000):
        text = json.dumps({"id": i, "tags": ["alpha", "beta", "gamma"] * 5, "note": "x" * 200})
        total += len(words.findall(text))
        total += len(json.loads(text)["tags"])
    return total


if __name__ == "__main__":
    print({"calls": project_calls, "stdlib": stdlib_heavy}[sys.argv[1]]())
