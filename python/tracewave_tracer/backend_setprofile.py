"""sys.setprofile backend (Python 3.9-3.11, or when sys.monitoring is unavailable).

The profile function sees every Python call and return. Generators report 'call' when resumed
and 'return' when they yield; an exception leaving a frame reports 'return' too, so the stack
stays balanced.
"""

from __future__ import annotations

import sys
import threading
from typing import Any

from .recorder import Recorder

NAME = "setprofile"


class SetprofileBackend:
    def __init__(self, recorder: Recorder) -> None:
        self._recorder = recorder

    def start(self) -> None:
        enter, leave = self._recorder.callbacks()

        def profile(frame: Any, event: str, arg: Any) -> None:
            if event == "call":
                enter(frame.f_code)
            elif event == "return":
                leave(frame.f_code)

        threading.setprofile(profile)  # threads started from now on
        sys.setprofile(profile)

    def stop(self) -> None:
        sys.setprofile(None)
        threading.setprofile(None)  # type: ignore[arg-type]
