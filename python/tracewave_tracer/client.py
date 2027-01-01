"""Connection to the extension: NDJSON over TCP, one way, flushed ~30 times a second.

Messages (one JSON object per line):
  {"k":"hello","v":1,"token":"...","py":"3.12.4","impl":"monitoring","pid":1234}
  {"k":"code","id":7,"file":"/abs/app.py","name":"Server.handle","line":12}
  {"k":"thread","id":140213,"name":"MainThread"}
  {"k":"batch","t":0.512,"ev":[[0.5011,0,7,140213]],"dropped":0,
   "stacks":{"140213":[3,7]},"lines":{"140213":[7,30]},"counts":{"7":120},"errors":{"9":1},
   "exc":{"9":["ValueError","bad input"]},"tcounts":{"140213":{"7":120}},
   "time":{"7":[0.84,0.31]}}
  {"k":"bye","exit":0}

Stacks are bottom first. `lines` gives, per thread, the innermost project frame's code id and
its current (1-based) line, sampled at flush time. Events are capped per batch (`dropped` counts
the rest); stacks and counts are always exact. `exc` holds the last new exception (type name,
first line of the message) per function that `errors` counted. `time` gives seconds spent in
calls that returned since the last batch, per function: [total, own]; total includes callees and
counts a recursive function once, own excludes callees.
"""

from __future__ import annotations

import json
import os
import platform
import socket
import sys
import threading
from typing import Any, Dict, List, Optional

from . import PROTOCOL_VERSION
from .recorder import Recorder

FLUSH_INTERVAL = 1 / 30


def warn(message: str) -> None:
    try:
        sys.stderr.write(f"[tracewave] {message}\n")
        sys.stderr.flush()
    except Exception:
        pass


class Client:
    def __init__(self, sock: socket.socket, token: str) -> None:
        self._sock = sock
        self._token = token
        self._recorder: Optional[Recorder] = None
        self._failed = False
        self._stop = threading.Event()
        self._flusher: Optional[threading.Thread] = None
        self._send_lock = threading.Lock()
        self._threads: Dict[int, str] = {}
        self._last_state: Any = None
        self.on_failure: Any = None

    @classmethod
    def connect(cls, port: int, token: str, timeout: float = 5.0) -> "Client":
        sock = socket.create_connection(("127.0.0.1", port), timeout=timeout)
        sock.settimeout(None)
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        return cls(sock, token)

    @property
    def failed(self) -> bool:
        return self._failed

    def hello(self, impl: str) -> None:
        self._send(
            [
                {
                    "k": "hello",
                    "v": PROTOCOL_VERSION,
                    "token": self._token,
                    "py": platform.python_version(),
                    "impl": impl,
                    "pid": os.getpid(),
                }
            ]
        )

    def start(self, recorder: Recorder) -> None:
        self._recorder = recorder
        self._flusher = threading.Thread(target=self._run, name="tracewave-flusher", daemon=True)
        self._flusher.start()

    def close(self, exit_code: int) -> None:
        """Stops the flusher, sends what is left and says goodbye."""
        self._stop.set()
        if self._flusher is not None:
            self._flusher.join(timeout=2)
        self.flush(final=True)
        self._send([{"k": "bye", "exit": exit_code}])
        try:
            self._sock.shutdown(socket.SHUT_WR)
        except OSError:
            pass
        try:
            self._sock.close()
        except OSError:
            pass

    # ---- flushing ----

    def _run(self) -> None:
        while not self._stop.wait(FLUSH_INTERVAL):
            if self._failed:
                return
            self.flush()

    def flush(self, final: bool = False) -> None:
        recorder = self._recorder
        if recorder is None or self._failed:
            return
        try:
            codes, events, dropped, counts = recorder.take()
            errors = recorder.take_errors()
            exceptions = recorder.take_exceptions()
            times = recorder.take_times()
            thread_counts = recorder.take_thread_counts()
            stacks = {} if final else recorder.stacks()
            lines = {} if final else self._sample_lines(recorder, stacks)
            messages: List[Dict[str, Any]] = list(codes)
            names = {t.ident: t.name for t in threading.enumerate()} if stacks else {}
            for ident in stacks:
                # The system can give a finished thread's ident to a new one: announce the new name.
                name = names.get(ident) or self._threads.get(ident) or f"Thread-{ident}"
                if self._threads.get(ident) != name:
                    self._threads[ident] = name
                    messages.append({"k": "thread", "id": ident, "name": name})
            state = (stacks, lines)
            if events or counts or errors or times or dropped or state != self._last_state or final:
                self._last_state = state
                messages.append(
                    {
                        "k": "batch",
                        "t": round(recorder.elapsed, 4),
                        "ev": [[round(t, 5), kind, cid, ident] for t, kind, cid, ident in events],
                        "dropped": dropped,
                        "stacks": {str(k): v for k, v in stacks.items()},
                        "lines": {str(k): v for k, v in lines.items()},
                        "counts": {str(k): v for k, v in counts.items()},
                        "errors": {str(k): v for k, v in errors.items()},
                        "exc": {str(k): list(v) for k, v in exceptions.items()},
                        "time": {
                            str(k): [round(total, 6), round(own, 6)] for k, (total, own) in times.items()
                        },
                        "tcounts": {
                            str(ident): {str(k): v for k, v in c.items()}
                            for ident, c in thread_counts.items()
                        },
                    }
                )
            if messages:
                self._send(messages)
        except Exception as error:  # never break the user's program
            self._fail(f"tracing stopped: {error!r}")

    @staticmethod
    def _sample_lines(recorder: Recorder, stacks: Dict[int, List[int]]) -> Dict[int, List[int]]:
        """Per thread with a stack: [code id, line] of its innermost project frame."""
        current = getattr(sys, "_current_frames", None)
        if current is None:  # not CPython: no running line
            return {}
        lines: Dict[int, List[int]] = {}
        frames = current()
        for ident in stacks:
            frame = frames.get(ident)
            while frame is not None:
                cid = recorder.code_id(frame.f_code)
                if cid is not None:
                    lines[ident] = [cid, frame.f_lineno]
                    break
                frame = frame.f_back
        del frames
        return lines

    def _send(self, messages: List[Dict[str, Any]]) -> None:
        if self._failed:
            return
        data = "".join(json.dumps(m, separators=(",", ":")) + "\n" for m in messages)
        try:
            with self._send_lock:
                self._sock.sendall(data.encode("utf-8"))
        except OSError as error:
            self._fail(f"lost the connection to VS Code ({error}); the program keeps running untraced")

    def _fail(self, message: str) -> None:
        if self._failed:
            return
        self._failed = True
        warn(message)
        callback = self.on_failure
        if callback is not None:
            try:
                callback()
            except Exception:
                pass
