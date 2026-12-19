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
from typing import Any, Callable, Dict, List, Optional, Tuple

MAX_EVENTS_PER_BATCH = 2000

ENTER = 0
RETURN = 1

Event = Tuple[float, int, int, int]


MAX_MESSAGE = 300
_OUTSIDE = object()  # what enter()/leave() callbacks return for non-project code


def describe(exception: Any) -> Tuple[str, str]:
    """Type name and first line of the message (capped), never raising."""
    try:
        kind = type(exception).__name__
    except Exception:
        kind = "Exception"
    try:
        message = str(exception)
    except Exception:
        message = ""
    message = message.strip().splitlines()[0] if message.strip() else ""
    if len(message) > MAX_MESSAGE:
        message = message[: MAX_MESSAGE - 1] + "…"
    return kind, message


class _ThreadState:
    __slots__ = (
        "stack",
        "counts",
        "events",
        "dropped",
        "sent_counts",
        "sent_dropped",
        "errors",
        "sent_errors",
        "exc",
        "sent_exc",
        "starts",
        "marks",
        "spent",
        "total",
        "own",
        "sent_total",
        "sent_own",
    )

    def __init__(self) -> None:
        self.stack: List[int] = []
        self.counts: Dict[int, int] = {}  # cumulative, written by the owning thread only
        self.events: List[Event] = []
        self.dropped = 0  # cumulative
        # Flusher side: what was already reported.
        self.sent_counts: Dict[int, int] = {}
        self.sent_dropped = 0
        # Functions left by an exception: cumulative per code id, like counts.
        self.errors: Dict[int, int] = {}
        self.sent_errors: Dict[int, int] = {}
        # The last exception per code id: (serial, type name, message); the serial tells new ones.
        self.exc: Dict[int, Tuple[int, str, str]] = {}
        self.sent_exc: Dict[int, int] = {}
        # Time, parallel to `stack`: when each frame started, and `spent` at that moment.
        # `spent` is the own time of every call that returned so far; what it grows by while a
        # frame is open is the time of that frame's callees.
        self.starts: List[float] = []
        self.marks: List[float] = []
        self.spent = 0.0
        # Cumulative seconds per code id: total (callees included) and own (callees excluded).
        self.total: Dict[int, float] = {}
        self.own: Dict[int, float] = {}
        self.sent_total: Dict[int, float] = {}
        self.sent_own: Dict[int, float] = {}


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
        # Registration only, never on the hot path. Reentrant: registering outside a backend
        # callback (uncaught()) runs the filter, whose own calls a backend may register.
        self._lock = threading.RLock()
        self._thread_counts: Dict[int, Dict[int, int]] = {}  # flusher side, from take()
        self._plain: Optional[Tuple[Callable[..., Any], Callable[..., Any]]] = None

    # ---- hot path (called by backends) ----

    def enter(self, code: Any) -> bool:
        """Records a call; returns False when `code` is not project code."""
        return self._slow()[0](code) is not _OUTSIDE

    def leave(self, code: Any) -> bool:
        """Records a return, yield or unwind; returns False when `code` is not project code."""
        return self._slow()[1](code) is not _OUTSIDE

    def _slow(self) -> Tuple[Callable[..., Any], Callable[..., Any]]:
        if self._plain is None:
            self._plain = self.callbacks(_OUTSIDE)
        return self._plain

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
                now = perf()
                ident = get_ident()
                state = threads_get(ident)
                if state is None:
                    state = threads[ident] = new_state()
                state.stack.append(cid)
                state.starts.append(now)
                state.marks.append(state.spent)
                counts = state.counts
                counts[cid] = counts.get(cid, 0) + 1
                events = state.events
                if _len(events) < cap:
                    events.append((now - t0, ENTER, cid, ident))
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
                now = perf()
                ident = get_ident()
                state = threads_get(ident)
                if state is None:
                    return None
                stack = state.stack
                if stack:
                    if stack[-1] != cid:
                        if cid not in stack:
                            stack = None  # a return without a recorded call: nothing to pop
                        else:
                            # Missed returns (e.g. tracing started mid-call): drop down to this
                            # frame; the dropped frames' time is unknown.
                            i = _len(stack) - 1 - stack[::-1].index(cid)
                            del stack[i + 1 :]
                            del state.starts[i + 1 :]
                            del state.marks[i + 1 :]
                    if stack:
                        stack.pop()
                        took = now - state.starts.pop()
                        spent = state.spent
                        mine = took - (spent - state.marks.pop())
                        state.spent = spent + mine
                        own = state.own
                        own[cid] = own.get(cid, 0.0) + mine
                        # Recursion: only the outermost call adds to the total.
                        if cid not in stack:
                            total = state.total
                            total[cid] = total.get(cid, 0.0) + took
                events = state.events
                if _len(events) < cap:
                    events.append((now - t0, RETURN, cid, ident))
                else:
                    state.dropped += 1
            except Exception:
                pass
            return None

        return enter, leave

    def count_callback(self, disable: Any = None) -> Callable[..., Any]:
        """count(code, *_): counts a call of project code and nothing else (counts mode).

        Returns `disable` for non-project code, like callbacks(). Stacks and time come from the
        sampler in that mode; each thread still writes only its own counts.
        """
        ids_get = self._ids.get
        register = self._register
        threads = self._threads
        threads_get = threads.get
        get_ident = threading.get_ident
        _id = id
        new_state = _ThreadState

        def count(code: Any, *_: Any) -> Any:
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
                counts = state.counts
                counts[cid] = counts.get(cid, 0) + 1
            except Exception:  # never break the user's program
                pass
            return None

        return count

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

    def error(self, code: Any, exception: Any = None) -> None:
        """Records that `code` was left by an exception (raised in it or passing through)."""
        try:
            cid = self._ids.get(id(code))
            if not cid:
                return
            ident = threading.get_ident()
            state = self._threads.get(ident)
            if state is None:
                state = self._threads[ident] = _ThreadState()
            errors = state.errors
            total = errors[cid] = errors.get(cid, 0) + 1
            if exception is not None:
                state.exc[cid] = (total, *describe(exception))
        except Exception:  # never break the user's program
            pass

    def uncaught(self, tb: Any, exception: Any = None) -> None:
        """Records the innermost project frame of an uncaught exception's traceback."""
        try:
            last = None
            while tb is not None:
                # Registers codes not seen yet (the sampler can miss a short call).
                if self.sampled_code(tb.tb_frame.f_code):
                    last = tb.tb_frame.f_code
                tb = tb.tb_next
            if last is not None:
                self.error(last, exception)
        except Exception:
            pass

    # ---- flusher side (one flusher thread) ----

    def take_thread_counts(self) -> Dict[int, Dict[int, int]]:
        """Calls per thread (thread ident → code id → calls) in the interval of the last take()."""
        counts, self._thread_counts = self._thread_counts, {}
        return counts

    def take_errors(self) -> Dict[int, int]:
        """Exceptions per code id since the last call (all threads)."""
        errors: Dict[int, int] = {}
        for state in list(self._threads.values()):
            snapshot = state.errors.copy()  # only its own thread writes it
            sent = state.sent_errors
            for cid, total in snapshot.items():
                delta = total - sent.get(cid, 0)
                if delta:
                    errors[cid] = errors.get(cid, 0) + delta
            state.sent_errors = snapshot
        return errors

    def take_exceptions(self) -> Dict[int, Tuple[str, str]]:
        """The last new exception per code id since the last call: (type name, message)."""
        found: Dict[int, Tuple[int, str, str]] = {}
        for state in list(self._threads.values()):
            snapshot = state.exc.copy()  # only its own thread writes it
            sent = state.sent_exc
            for cid, info in snapshot.items():
                if info[0] != sent.get(cid):
                    sent[cid] = info[0]
                    found[cid] = info
        return {cid: (kind, message) for cid, (_, kind, message) in found.items()}

    def take_times(self) -> Dict[int, Tuple[float, float]]:
        """Seconds per code id since the last call (all threads): (total, own)."""
        found: Dict[int, List[float]] = {}
        for state in list(self._threads.values()):
            for index, (current, sent_name) in enumerate(
                ((state.total, "sent_total"), (state.own, "sent_own"))
            ):
                snapshot = current.copy()  # only its own thread writes it
                sent: Dict[int, float] = getattr(state, sent_name)
                for cid, value in snapshot.items():
                    delta = value - sent.get(cid, 0.0)
                    if delta > 1e-7:
                        entry = found.setdefault(cid, [0.0, 0.0])
                        entry[index] += delta
                setattr(state, sent_name, snapshot)
        return {cid: (v[0], v[1]) for cid, v in found.items()}

    def take(self) -> Tuple[List[Dict[str, Any]], List[Event], int, Dict[int, int]]:
        """New code announcements, events, dropped count and counts since the last call.

        Per-thread counts of the same interval are kept for `take_thread_counts()`.

        Events are taken before codes: an event is appended after its code was registered, so
        every event taken here refers to a code that is announced now or was earlier.
        """
        events: List[Event] = []
        dropped = 0
        counts: Dict[int, int] = {}
        per_thread: Dict[int, Dict[int, int]] = {}
        for ident, state in list(self._threads.items()):
            n = len(state.events)
            if n:
                events.extend(state.events[:n])
                del state.events[:n]  # atomic: appends after the first n are kept
            total_dropped = state.dropped
            dropped += total_dropped - state.sent_dropped
            state.sent_dropped = total_dropped
            snapshot = state.counts.copy()  # atomic copy of a dict only its thread writes
            sent = state.sent_counts
            mine: Dict[int, int] = {}
            for cid, total in snapshot.items():
                delta = total - sent.get(cid, 0)
                if delta:
                    counts[cid] = counts.get(cid, 0) + delta
                    mine[cid] = delta
            if mine:
                per_thread[ident] = mine
            state.sent_counts = snapshot
        self._thread_counts = per_thread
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

    def sampled_code(self, code: Any) -> int:
        """Code id for a frame seen by the sampler (registering it on first sight); 0 outside."""
        cid = self._ids.get(id(code))
        if cid is None:
            cid = self._register(code)
        return cid

    def code_id(self, code: Any) -> "int | None":
        cid = self._ids.get(id(code))
        return cid or None

    @property
    def elapsed(self) -> float:
        return time.perf_counter() - self._t0
