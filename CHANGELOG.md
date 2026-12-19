# Changelog

## 0.1.0

First release.

- **Project map** from the language servers (functions and calls), cached per file and updated
  on save; file-level view for large projects with expand on demand. Python files are mapped even
  without a language server.
- **Debug mode** for any debug adapter: the paused call stack lights up and the map follows it.
- **Live mode** for Python 3.9+: **Run with Live Map** runs a file with a bundled stdlib tracer
  and animates the map while it runs; the running line is highlighted in the editor.
- **Live mode for JavaScript and TypeScript** (Node 18+; TypeScript through Node's type
  stripping): a preloaded tracer reads stacks, exact call counts and exceptions through Node's
  inspector, with no dependencies and no change to the program (`tracewave.nodePath`).
- **Heatmap** of call counts, **thread colours** with a legend.
- **Filters**: one folder, or only what ran.
- **Find in Map** (Ctrl+F in the map): find a function by name and jump to it.
- **Counts live mode** (`tracewave.liveMode: counts`, now the default): exact call counts with
  sampled stacks and time; about 3× faster than `exact` on Python.
- Compare: a **toolbar button**, and renamed or moved functions are matched with their old name.
- Dragging a function no longer stretches its routed call lines across other files.
- **Sampled live runs** (`tracewave.liveMode: sampled`): no per-call hooks, so Python and Node
  run at close to full speed; calls and times become estimates.
- **Compare Recordings…**: mark the functions that started failing, ran only in one run, or
  got slower or faster between two runs.
- **Time per function** in live runs: total and own time on hover, a **Slowest** list, and a
  heatmap by time. Python times every call; Node estimates from its CPU profile samples.
- **Console look**: a black map with files as module panels and functions as chips, laid out
  left to right with dagre; the running path in green with moving dots, exceptions in red, call
  counters, a status bar with calls per second, a minimap and hover details. Calls between
  modules are routed around other modules, in their own lanes, instead of through their chips.
- **Exceptions**: live mode reports functions that raised; debug mode marks the function where it
  stopped on an exception. A badge beside the chip names the exception's type (`! ValueError`),
  and hovering shows its message.
- **Stuck and looping hints**: while code runs, a thread that makes no calls and whose stack
  doesn't change for 3 s is marked **stuck?** (`tracewave.stuckSeconds`); a function that stays on
  the stack for 10 s while its thread only calls functions it already called is marked
  **looping?** (`tracewave.loopSeconds`). Live mode counts calls per thread, so a busy thread
  doesn't hide a stuck one. The hint names the file and line where the code is (`app.py:42`);
  clicking it opens that line.
- **Recordings**: replay the last run with a timeline (play, pause, scrub, speed), save it as
  `.tracewave.jsonl` and open it later.
