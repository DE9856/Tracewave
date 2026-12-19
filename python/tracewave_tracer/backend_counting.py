"""Counts mode: exact call counts, with stacks and time from the sampler.

The only hook on calls counts them: sys.monitoring PY_START on 3.12+ (disabled per location for
code outside the project, plus PY_UNWIND to see exceptions), or a profile function that handles
only 'call' events on older Pythons. No stack, no events and no clock per call, which is where
exact mode spends its time; the sampler (backend_sampler) fills in stacks and time.
"""

from __future__ import annotations

import os
import sys
import threading
from typing import Any, Optional

from . import backend_monitoring
from .backend_sampler import SamplerBackend
from .recorder import Recorder

NAME = "counts"


def available() -> bool:
    return hasattr(sys, "_current_frames")


class CountingBackend:
    def __init__(self, recorder: Recorder) -> None:
        self._recorder = recorder
        self._sampler = SamplerBackend(recorder, count_calls=False)
        self._tool: Optional[int] = None
        self._profiling = False

    @property
    def sees_unwind(self) -> bool:
        """Whether every frame an exception leaves is reported (sys.monitoring only)."""
        return self._tool is not None

    @property
    def name(self) -> str:
        return f"{NAME} ({'monitoring' if self._tool is not None else 'setprofile'})"

    def start(self) -> None:
        use_monitoring = (
            os.environ.get("TRACEWAVE_BACKEND", "auto") != "setprofile"
            and backend_monitoring.available()
        )
        if use_monitoring:
            try:
                self._start_monitoring()
            except Exception:
                self._tool = None
        if self._tool is None:
            self._start_profile()
        self._sampler.start()

    def _start_monitoring(self) -> None:
        mon: Any = getattr(sys, "monitoring")
        tool = backend_monitoring.free_tool(mon)
        mon.use_tool_id(tool, "tracewave")
        self._tool = tool
        events = mon.events
        record_error = self._recorder.error

        def on_unwind(code: Any, offset: int, exception: BaseException) -> None:
            record_error(code, exception)

        mon.register_callback(tool, events.PY_START, self._recorder.count_callback(mon.DISABLE))
        mon.register_callback(tool, events.PY_UNWIND, on_unwind)
        mon.set_events(tool, events.PY_START | events.PY_UNWIND)

    def _start_profile(self) -> None:
        count = self._recorder.count_callback()

        def profile(frame: Any, event: str, arg: Any) -> None:
            if event == "call":
                count(frame.f_code)

        threading.setprofile(profile)
        sys.setprofile(profile)
        self._profiling = True

    def stop(self) -> None:
        try:
            if self._tool is not None:
                mon: Any = getattr(sys, "monitoring")
                tool, self._tool = self._tool, None
                mon.set_events(tool, 0)
                mon.register_callback(tool, mon.events.PY_START, None)
                mon.register_callback(tool, mon.events.PY_UNWIND, None)
                mon.free_tool_id(tool)
            if self._profiling:
                self._profiling = False
                sys.setprofile(None)
                threading.setprofile(None)  # type: ignore[arg-type]
        finally:
            self._sampler.stop()
