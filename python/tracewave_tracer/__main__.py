"""Runs a Python program the way `python` would, while streaming its activity to VS Code.

    python -m tracewave_tracer script.py [args...]
    python -m tracewave_tracer -m package.module [args...]

Environment: TRACEWAVE_PORT and TRACEWAVE_TOKEN (where to connect), TRACEWAVE_ROOT (the
project folder; default: current directory), TRACEWAVE_BACKEND (auto, monitoring or setprofile)
and TRACEWAVE_MODE: exact (the default), counts (exact call counts, sampled stacks and time) or
sample (no hooks on calls at all; calls and times are estimates).
If anything about tracing fails, the program still runs, untraced, with a warning on stderr.
"""

from __future__ import annotations

import os
import runpy
import sys
import threading
import tokenize
import types
from typing import Any, Callable, List, Optional, Tuple

from . import backend_counting, backend_monitoring, backend_sampler, backend_setprofile
from .client import Client, warn
from .filters import ProjectFilter
from .recorder import Recorder

USAGE = "usage: python -m tracewave_tracer (script.py | -m module) [args...]"
_PACKAGE_DIR = os.path.normcase(os.path.dirname(os.path.realpath(__file__)))


def _parse(argv: List[str]) -> Optional[Tuple[str, str, List[str]]]:
    if not argv:
        return None
    if argv[0] == "-m":
        return ("module", argv[1], argv[2:]) if len(argv) > 1 else None
    if argv[0].startswith("-"):
        return None
    return "script", argv[0], argv[1:]


def _run_script(path: str, args: List[str]) -> None:
    path = os.path.abspath(path)
    sys.argv = [path, *args]
    sys.path[0] = os.path.dirname(path)
    if os.path.isdir(path) or not path.endswith((".py", ".pyw")) and _is_zip(path):
        runpy.run_path(path, run_name="__main__")  # folder or zip with __main__.py
        return
    module = types.ModuleType("__main__")
    module.__file__ = path
    module.__builtins__ = __builtins__  # type: ignore[attr-defined]
    module.__cached__ = None  # type: ignore[attr-defined]
    sys.modules["__main__"] = module
    with tokenize.open(path) as source_file:
        source = source_file.read()
    code = compile(source, path, "exec", dont_inherit=True)
    exec(code, module.__dict__)


def _is_zip(path: str) -> bool:
    import zipfile

    return zipfile.is_zipfile(path)


def _run_module(name: str, args: List[str]) -> None:
    sys.argv = [name, *args]
    sys.path[0] = os.getcwd()
    run_as_main: Optional[Callable[..., Any]] = getattr(runpy, "_run_module_as_main", None)
    if run_as_main is not None:
        run_as_main(name, alter_argv=True)
    else:
        runpy.run_module(name, run_name="__main__", alter_sys=True)


def _connect() -> Optional[Client]:
    port = os.environ.get("TRACEWAVE_PORT")
    token = os.environ.get("TRACEWAVE_TOKEN", "")
    if not port:
        warn("TRACEWAVE_PORT is not set; running untraced")
        return None
    try:
        return Client.connect(int(port), token)
    except (OSError, ValueError) as error:
        warn(f"could not connect to VS Code on port {port} ({error}); running untraced")
        return None


def _make_backend(recorder: Recorder) -> Any:
    if os.environ.get("TRACEWAVE_MODE") == "counts":
        if backend_counting.available():
            counting = backend_counting.CountingBackend(recorder)
            counting.start()
            return counting
        warn("counts mode needs sys._current_frames (CPython); tracing every call instead")
    if os.environ.get("TRACEWAVE_MODE") == "sample":
        if backend_sampler.available():
            sampler = backend_sampler.SamplerBackend(recorder)
            sampler.start()
            return sampler
        warn("sampling needs sys._current_frames (CPython); tracing every call instead")
    choice = os.environ.get("TRACEWAVE_BACKEND", "auto")
    if choice != "setprofile" and backend_monitoring.available():
        backend = backend_monitoring.MonitoringBackend(recorder)
        try:
            backend.start()
            return backend
        except Exception as error:
            if choice == "monitoring":
                raise
            warn(f"sys.monitoring unavailable ({error}); using sys.setprofile")
    backend = backend_setprofile.SetprofileBackend(recorder)
    backend.start()
    return backend


def _backend_name(backend: Any) -> str:
    if isinstance(backend, backend_counting.CountingBackend):
        return backend.name
    if isinstance(backend, backend_sampler.SamplerBackend):
        return backend_sampler.NAME
    if isinstance(backend, backend_monitoring.MonitoringBackend):
        return backend_monitoring.NAME
    return backend_setprofile.NAME


def _join_threads() -> None:
    """What the interpreter does at exit: wait for non-daemon threads, still traced."""
    current = threading.current_thread()
    for thread in threading.enumerate():
        if thread is not current and not thread.daemon and thread.is_alive():
            try:
                thread.join()
            except Exception:
                pass


_RUNPY = os.path.normcase(os.path.realpath(runpy.__file__ or "runpy.py"))


def _trim(tb: Any) -> Any:
    """Drops the tracer's and runpy's frames from the top of a traceback."""
    while tb is not None:
        filename = os.path.normcase(os.path.realpath(tb.tb_frame.f_code.co_filename))
        if not (filename.startswith(_PACKAGE_DIR + os.sep) or filename == _RUNPY):
            break
        tb = tb.tb_next
    return tb


def _report(error: BaseException) -> None:
    """Prints an uncaught exception like Python does, without the tracer's frames."""
    tb = _trim(error.__traceback__)
    # The default hook prints the exception's own traceback, so replace that too.
    error = error.with_traceback(tb)
    try:
        sys.excepthook(type(error), error, tb)
    except Exception:
        pass


def main() -> int:
    parsed = _parse(sys.argv[1:])
    if parsed is None:
        print(USAGE, file=sys.stderr)
        return 2
    kind, target, args = parsed

    client = _connect()
    backend: Any = None
    if client is not None:
        try:
            recorder = Recorder(ProjectFilter(os.environ.get("TRACEWAVE_ROOT") or os.getcwd()))
            backend = _make_backend(recorder)
            client.on_failure = backend.stop
            client.hello(_backend_name(backend))
            client.start(recorder)
        except Exception as error:
            warn(f"could not start tracing ({error!r}); running untraced")
            if backend is not None:
                backend.stop()
            backend = None

    exit_code: Any = 0
    pending_exit: Optional[SystemExit] = None
    # sys.monitoring sees every frame an exception leaves; setprofile can't tell an exceptional
    # return from a normal one, so there only the uncaught exception's origin is reported.
    report_uncaught = backend is not None and not (
        isinstance(backend, backend_monitoring.MonitoringBackend)
        or getattr(backend, "sees_unwind", False)
    )
    try:
        if kind == "module":
            _run_module(target, args)
        else:
            _run_script(target, args)
    except SystemExit as error:
        pending_exit = error
        exit_code = error.code if isinstance(error.code, int) else (0 if error.code is None else 1)
    except KeyboardInterrupt as error:
        _report(error)
        exit_code = 130
    except BaseException as error:
        if report_uncaught:
            recorder.uncaught(error.__traceback__, error)
        _report(error)
        exit_code = 1
    finally:
        _join_threads()
        if backend is not None:
            try:
                backend.stop()
            except Exception:
                pass
        if client is not None and backend is not None:
            client.close(exit_code if isinstance(exit_code, int) else 1)

    if pending_exit is not None:
        raise pending_exit  # Python prints a non-int code and picks the exit status
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
