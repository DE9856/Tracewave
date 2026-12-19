"""Sampling backend: no hooks on calls at all, so the program runs at close to full speed.

A daemon thread looks at every thread's frames (`sys._current_frames()`) a few hundred times a
second and fills the recorder's per-thread state from what it sees: the stack of project
functions, time (each sample's interval goes to the innermost project function as own time and
once to every distinct function on the stack as total time) and calls (a frame that was not there
in the previous sample is a new call). Calls and times are estimates: calls shorter than the
interval may be missed, a call that replaces the same function's call between two samples can
reuse its frame's address and look like the same call (so counts are a lower bound), and
exceptions are only reported when uncaught.

The sampler is the only writer of the state; it replaces a thread's stack list instead of changing
it, so the flusher can read it at any time. It keeps no frame objects between samples (that would
keep the program's locals alive): only their ids.
"""

from __future__ import annotations

import sys
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

from .recorder import Recorder, _ThreadState

NAME = "sampling"
INTERVAL = 0.004  # seconds between samples
_OWN_THREADS = ("tracewave-",)


def available() -> bool:
    return hasattr(sys, "_current_frames")


class SamplerBackend:
    def __init__(
        self, recorder: Recorder, interval: float = INTERVAL, count_calls: bool = True
    ) -> None:
        self._recorder = recorder
        # False in counts mode, where a hook on every call counts them exactly.
        self._count_calls = count_calls
        self._interval = interval
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        # Per thread: (frame id, code id) of each project frame in the last sample, bottom first.
        self._last: Dict[int, List[Tuple[int, int]]] = {}
        self._last_time = 0.0

    def start(self) -> None:
        if not available():
            raise RuntimeError("sys._current_frames is not available")
        self._last_time = time.perf_counter()
        self._thread = threading.Thread(target=self._run, name="tracewave-sampler", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=1)
        self._thread = None
        # The program has finished: nothing is running any more.
        for state in list(self._recorder._threads.values()):
            state.stack = []

    def _run(self) -> None:
        while not self._stop.wait(self._interval):
            try:
                self.sample()
            except Exception:  # never break the user's program
                pass

    def sample(self) -> None:
        """Takes one sample of every thread (also called directly by tests)."""
        now = time.perf_counter()
        dt = now - self._last_time
        self._last_time = now
        recorder = self._recorder
        threads = recorder._threads
        skip = _own_idents()
        frames = sys._current_frames()
        try:
            seen = set()
            for ident, frame in frames.items():
                if ident in skip:
                    continue
                seen.add(ident)
                stack: List[Tuple[int, int]] = []
                while frame is not None:
                    cid = recorder.sampled_code(frame.f_code)
                    if cid:
                        stack.append((id(frame), cid))
                    frame = frame.f_back
                stack.reverse()
                state = threads.get(ident)
                if state is None:
                    if not stack:
                        continue
                    state = threads[ident] = _ThreadState()
                self._apply(state, self._last.get(ident, []), stack, dt, self._count_calls)
                self._last[ident] = stack
            for ident in list(self._last):
                if ident not in seen:  # the thread has ended
                    del self._last[ident]
                    state = threads.get(ident)
                    if state is not None:
                        state.stack = []
        finally:
            del frames
            frame = None

    @staticmethod
    def _apply(
        state: _ThreadState,
        before: List[Tuple[int, int]],
        now: List[Tuple[int, int]],
        dt: float,
        count_calls: bool = True,
    ) -> None:
        # Frames below the first difference are the same calls as in the last sample.
        same = 0
        while same < len(before) and same < len(now) and before[same] == now[same]:
            same += 1
        if count_calls:
            counts = state.counts
            for _, cid in now[same:]:
                counts[cid] = counts.get(cid, 0) + 1
        if now:
            own = state.own
            top = now[-1][1]
            own[top] = own.get(top, 0.0) + dt
            total = state.total
            for cid in {cid for _, cid in now}:
                total[cid] = total.get(cid, 0.0) + dt
        state.stack = [cid for _, cid in now]


def _own_idents() -> Any:
    """The tracer's own threads (sampler, flusher): never sampled."""
    return {
        t.ident
        for t in threading.enumerate()
        if t.name.startswith(_OWN_THREADS) and t.ident is not None
    }
