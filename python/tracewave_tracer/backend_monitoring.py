"""sys.monitoring backend (Python 3.12+): low overhead, non-project code is disabled per location."""

from __future__ import annotations

import sys
from typing import Any, Optional

from .recorder import Recorder

NAME = "monitoring"
# PROFILER_ID first; the others are free unless another tool took them.
_PREFERRED_TOOL_IDS = (2, 3, 4, 5)


def available() -> bool:
    return hasattr(sys, "monitoring")


def free_tool(mon: Any) -> int:
    """A sys.monitoring tool id nobody uses, or RuntimeError."""
    tool = next((i for i in _PREFERRED_TOOL_IDS if mon.get_tool(i) is None), None)
    if tool is None:
        raise RuntimeError("no free sys.monitoring tool id (another profiler or debugger is active)")
    return tool


class MonitoringBackend:
    def __init__(self, recorder: Recorder) -> None:
        self._recorder = recorder
        self._tool: Optional[int] = None

    def start(self) -> None:
        mon: Any = getattr(sys, "monitoring")
        tool = free_tool(mon)
        mon.use_tool_id(tool, "tracewave")
        self._tool = tool
        events = mon.events
        # Local events (start, resume, return, yield) may return DISABLE, which turns them off
        # for that code location: after the first call, code outside the project costs nothing.
        on_start, on_return = self._recorder.callbacks(mon.DISABLE)
        # PY_UNWIND and PY_THROW can't be disabled (returning DISABLE there is an error).
        enter_only, leave_only = self._recorder.callbacks(None)

        record_error = self._recorder.error

        def on_unwind(code: Any, offset: int, exception: BaseException) -> None:
            record_error(code, exception)
            leave_only(code)

        def on_throw(code: Any, offset: int, exception: BaseException) -> None:
            enter_only(code)

        mon.register_callback(tool, events.PY_START, on_start)
        mon.register_callback(tool, events.PY_RESUME, on_start)
        mon.register_callback(tool, events.PY_RETURN, on_return)
        mon.register_callback(tool, events.PY_YIELD, on_return)
        mon.register_callback(tool, events.PY_UNWIND, on_unwind)
        mon.register_callback(tool, events.PY_THROW, on_throw)
        mon.set_events(
            tool,
            events.PY_START
            | events.PY_RESUME
            | events.PY_RETURN
            | events.PY_YIELD
            | events.PY_UNWIND
            | events.PY_THROW,
        )

    def stop(self) -> None:
        if self._tool is None:
            return
        mon: Any = getattr(sys, "monitoring")
        try:
            mon.set_events(self._tool, 0)
            for event in (
                mon.events.PY_START,
                mon.events.PY_RESUME,
                mon.events.PY_RETURN,
                mon.events.PY_YIELD,
                mon.events.PY_UNWIND,
                mon.events.PY_THROW,
            ):
                mon.register_callback(self._tool, event, None)
            mon.free_tool_id(self._tool)
        finally:
            self._tool = None
