"""Two worker threads calling project functions; for checking per-thread stacks on the map."""

import threading
import time


def step(name, i):
    time.sleep(0.05)
    return f"{name}:{i}"


def work(name, count):
    return [step(name, i) for i in range(count)]


def worker(name):
    print(len(work(name, 40)), "steps in", name)


def main():
    threads = [threading.Thread(target=worker, args=(n,), name=n) for n in ("left", "right")]
    for t in threads:
        t.start()
    for t in threads:
        t.join()


if __name__ == "__main__":
    main()
