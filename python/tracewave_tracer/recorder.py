"""Per-thread stacks of project functions, kept exact by the backends' enter/leave calls.

The hot path (enter/leave) runs on every Python call and return, so it does as little as
possible: a dict lookup by id(code), a list append or pop, a counter and a bounded event append.
Everything else happens in the client's flusher thread, ~30 times a second.

Each thread writes only its own state. The flusher never swaps containers a traced thread may be
writing to (that loses or double-counts updates): counts are cumulative and the flusher sends the
difference since its last snapshot; events are taken with one atomic slice-and-delete.
"""

from __future__ import annotations

import threading
import time
from typing import Any, Callable, Dict, List, Tuple

MAX_EVENTS_PER_BATCH = 2000

ENTER = 0
RETURN = 1

Event = Tuple[float, int, int, int]


class _ThreadState:
    __slots__ = ("stack", "counts", "events", "dropped", "sent_counts", "sent_dropped")

    def __init__(self) -> None:
        self.stack: List[int] = []
        self.counts: Dict[int, int] = {}  # cumulative, written by the owning thread only
        self.events: List[Event] = []
        self.dropped = 0  # cumulative
        # Flusher side: what was already reported.
        self.sent_counts: Dict[int, int] = {}
        self.sent_dropped = 0


class Recorder:
    def __init__(self, is_project: Callable[[str], bool]) -> None:
        self._is_project = is_project
        # id(code) -> small int id, or 0 when the code is not project code.
        self._ids: Dict[int, int] = {}
        # Every code object checked, kept alive so its id() is never reused by another one (a
        # freed non-project code's id taken by a project function would hide that function).
        self._seen: List[Any] = []
        self._count = 0
        self._new_codes: List[Dict[str, Any]] = []
        self._threads: Dict[int, _ThreadState] = {}
        self._t0 = time.perf_counter()
        self._lock = threading.Lock()  # registration only, never on the hot path

    # ---- hot path (called by backends) ----

    def enter(self, code: Any) -> bool:
        """Records a call; returns False when `code` is not project code."""
        try:
            cid = self._ids.get(id(code))
            if cid is None:
                cid = self._register(code)
            if not cid:
                return False
            ident = threading.get_ident()
            state = self._threads.get(ident)
            if state is None:
                state = self._threads[ident] = _ThreadState()
            state.stack.append(cid)
            counts = state.counts
            counts[cid] = counts.get(cid, 0) + 1
            events = state.events
            if len(events) < MAX_EVENTS_PER_BATCH:
                events.append((time.perf_counter() - self._t0, ENTER, cid, ident))
            else:
                state.dropped += 1
            return True
        except Exception:  # never break the user's program
            return False

    def leave(self, code: Any) -> bool:
        """Records a return, yield or unwind; returns False when `code` is not project code."""
        try:
            cid = self._ids.get(id(code))
            if cid is None:
                cid = self._register(code)
            if not cid:
                return False
            ident = threading.get_ident()
            state = self._threads.get(ident)
            if state is None:
                return True  # a return without a recorded call: nothing to pop
            stack = state.stack
            if stack:
                if stack[-1] == cid:
                    stack.pop()
                elif cid in stack:
                    # Missed a return (e.g. tracing started mid-call): drop down to this frame.
                    i = len(stack) - 1 - stack[::-1].index(cid)
                    del stack[i:]
            events = state.events
            if len(events) < MAX_EVENTS_PER_BATCH:
                events.append((time.perf_counter() - self._t0, RETURN, cid, ident))
            else:
                state.dropped += 1
            return True
        except Exception:
            return False

    # ---- fast callbacks ----

    def callbacks(self, disable: Any = None) -> Tuple[Callable[..., Any], Callable[..., Any]]:
        """enter(code, *_) and leave(code, *_) with the hot path inlined and names bound locally.

        Same behaviour as enter()/leave(), but they return `disable` (sys.monitoring.DISABLE) for
        non-project code, so a backend can register them directly as callbacks: one Python frame
        per event instead of two.
        """
        ids_get = self._ids.get
        register = self._register
        threads = self._threads
        threads_get = threads.get
        get_ident = threading.get_ident
        perf = time.perf_counter
        t0 = self._t0
        cap = MAX_EVENTS_PER_BATCH
        _id = id
        _len = len
        new_state = _ThreadState

        def enter(code: Any, *_: Any) -> Any:
            try:
                cid = ids_get(_id(code))
                if cid is None:
                    cid = register(code)
                if not cid:
                    return disable
                ident = get_ident()
                state = threads_get(ident)
                if state is None:
                    state = threads[ident] = new_state()
                state.stack.append(cid)
                counts = state.counts
                counts[cid] = counts.get(cid, 0) + 1
                events = state.events
                if _len(events) < cap:
                    events.append((perf() - t0, ENTER, cid, ident))
                else:
                    state.dropped += 1
            except Exception:  # never break the user's program
                pass
            return None

        def leave(code: Any, *_: Any) -> Any:
            try:
                cid = ids_get(_id(code))
                if cid is None:
                    cid = register(code)
                if not cid:
                    return disable
                ident = get_ident()
                state = threads_get(ident)
                if state is None:
                    return None
                stack = state.stack
                if stack:
                    if stack[-1] == cid:
                        stack.pop()
                    elif cid in stack:
                        i = _len(stack) - 1 - stack[::-1].index(cid)
                        del stack[i:]
                events = state.events
                if _len(events) < cap:
                    events.append((perf() - t0, RETURN, cid, ident))
                else:
                    state.dropped += 1
            except Exception:
                pass
            return None

        return enter, leave

    # ---- registration ----

    def _register(self, code: Any) -> int:
        with self._lock:
            existing = self._ids.get(id(code))
            if existing is not None:
                return existing
            self._seen.append(code)
            filename = getattr(code, "co_filename", "")
            if not self._is_project(filename):
                self._ids[id(code)] = 0
                return 0
            self._count += 1
            cid = self._count
            name = getattr(code, "co_qualname", None) or getattr(code, "co_name", "?")
            self._new_codes.append(
                {"k": "code", "id": cid, "file": filename, "name": name, "line": code.co_firstlineno}
            )
            self._ids[id(code)] = cid
            return cid

    # ---- flusher side (one flusher thread) ----

    def take(self) -> Tuple[List[Dict[str, Any]], List[Event], int, Dict[int, int]]:
        """New code announcements, events, dropped count and counts since the last call.

        Events are taken before codes: an event is appended after its code was registered, so
        every event taken here refers to a code that is announced now or was earlier.
        """
        events: List[Event] = []
        dropped = 0
        counts: Dict[int, int] = {}
        for state in list(self._threads.values()):
            n = len(state.events)
            if n:
                events.extend(state.events[:n])
                del state.events[:n]  # atomic: appends after the first n are kept
            total_dropped = state.dropped
            dropped += total_dropped - state.sent_dropped
            state.sent_dropped = total_dropped
            snapshot = state.counts.copy()  # atomic copy of a dict only its thread writes
            sent = state.sent_counts
            for cid, total in snapshot.items():
                delta = total - sent.get(cid, 0)
                if delta:
                    counts[cid] = counts.get(cid, 0) + delta
            state.sent_counts = snapshot
        events.sort(key=lambda e: e[0])
        with self._lock:
            codes, self._new_codes = self._new_codes, []
        return codes, events, dropped, counts

    def stacks(self) -> Dict[int, List[int]]:
        """Non-empty stacks per thread, bottom first."""
        return {
            ident: list(state.stack)
            for ident, state in list(self._threads.items())
            if state.stack
        }

    def code_id(self, code: Any) -> "int | None":
        cid = self._ids.get(id(code))
        return cid or None

    @property
    def elapsed(self) -> float:
        return time.perf_counter() - self._t0
