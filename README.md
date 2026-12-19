# Tracewave

**See your code run.** Tracewave draws a map of your project (files, functions and who calls
whom) and lights up the code as it executes. The running function glows, the call stack is
traced along the map, recently run functions fade out, and the running line is highlighted in
the editor.

- **Debug mode** works with any language VS Code can debug: pause at a breakpoint and the paused
  call stack lights up on the map.
- **Live mode** runs a Python, JavaScript or TypeScript program and animates the map while it
  runs (Python 3.9+ or Node.js 18+, nothing to install).
- **Heatmap** tints every function by how often it was called.
- **Replay** any run: scrub back and forth, slow it down, or save it as a recording to share.

## Getting started

1. Open a folder and run **Tracewave: Open Map** from the Command Palette. Tracewave maps the
   workspace in the background; small projects open fully expanded, larger ones at file level
   (double-click a file to expand it).
2. Click a function on the map to open it in the editor. **Reveal in Map** (editor or Explorer
   context menu) does the opposite.
3. Then either:
   - **Debug** as usual (F5). Whenever execution pauses, the stack is drawn on the map and the
     map follows the paused function.
   - Open a Python, JavaScript or TypeScript file and click **Run with Live Map** (▷ in the editor
     title bar). The program runs in a terminal while the map lights up. TypeScript runs with
     Node's built-in type stripping (Node 22.18+).

When a run ends, **Replay last run** in the map's toolbar plays it back with a timeline.

## Reading the map

Each file is a module panel with its functions stacked inside as chips (ƒ function, ◆ method,
+ constructor). Modules are laid out left to right following the calls between them; a big
project is packed into a grid.

| On the map                              | Meaning                                              |
| --------------------------------------- | ---------------------------------------------------- |
| Chip with a white outline and glow      | The function running right now (top of a stack)      |
| Green outline                           | A caller further down the call stack                 |
| Green trace with moving dots            | The call path of the current stack                   |
| Green edge that cools to grey           | Ran in the last 1.5 seconds                          |
| Red outline, red LED, `!n`              | Raised an exception (or the debugger stopped on one) |
| `! ValueError` beside a chip            | The last exception's type; hover for its message     |
| Dashed yellow outline, `stuck? L42 5s`  | No progress for a while: an endless loop, or waiting on input, a lock or the network. The status bar names the file and line; click it to open the line |
| Dashed yellow outline, `looping? 12s`   | One function has stayed on the stack, calling only what it called before: an endless loop, or just a long one |
| Dashed grey trace                       | A call seen only at runtime                          |
| Number and LED on a chip                | Calls in this run                                    |
| Bar along a chip's bottom (Heatmap on)  | Call count, on a log scale                           |
| Brackets around a module                | Code is running in it                                |

The main thread is green; other threads get amber, blue, purple and orange, named in the
legend. In live mode, exceptions are counted for every function they leave (Python 3.12+), for
the function that raised an uncaught one (3.9–3.11), or for the function that threw, caught or
not (Node). High-contrast themes get a plain version
without glows or particles, and nothing moves when the system asks for reduced motion.

### Toolbar

- **Find** (Ctrl+F in the map): type part of a function's name (or its file, or a few of its
  letters in order) and press Enter to jump to it; its file is expanded if needed.
- **Fit**, **Re-layout**, **Expand all**, **Collapse all**.
- **Heatmap**: tint functions by call count in the current or last run.
- **Slowest**: the functions that took the most time in a live run (own time: not counting the
  functions they called). Click one to find it on the map; **Heatmap by time** shades the map
  and its counters by own time instead of calls. Hovering a function shows its total and own
  time.
- **Only what ran**: hide everything that didn't run.
- **Folder**: show one folder of the project.
- **Replay last run**: open the timeline (play, pause, scrub, 0.25× to 8× speed).

## Recordings

Every live run, debug session and demo is kept in memory (setting `tracewave.recordRuns`).

- **Tracewave: Replay Last Run** plays it back on the map as it was during the run.
- **Tracewave: Save Last Run as Recording…** writes a `.tracewave.jsonl` file: a snapshot of the
  map and every update with its time. Recordings are plain JSON lines.
- **Tracewave: Open Recording…** (or right-click a `.tracewave.jsonl` file in the Explorer)
  replays a saved recording, even after the code has changed.
- **Tracewave: Compare Recordings…** (or the compare button in the map's toolbar) puts two runs
  side by side: pick the run before a change
  and the run after (the last run or a saved recording). The map marks each function that
  changed: **! fails now**, **+ new**, **− not run**, **▲ 3.1×** slower, **▼ 2.0×** faster,
  **✓ no error**, **↷ renamed**. Speed compares own time when both runs were timed, and calls
  otherwise. A function you renamed, or moved to another file, is matched with its old self
  (same name in another file; or in the same file, a similar name or a body of the same size in
  the same place), and its row says what it was called. A list of the changes opens beside the
  map; click one to find it. One run of each is noisy: changes under 25% (or 2 ms, or 2 calls)
  are ignored, but timing differences can still come and go between runs.

## Commands

| Command                                   | What it does                                            |
| ----------------------------------------- | ------------------------------------------------------- |
| Tracewave: Open Map                       | Shows the map                                           |
| Tracewave: Refresh Map                    | Maps every file again, ignoring the cache               |
| Tracewave: Reveal in Map                  | Centres the function at the cursor on the map           |
| Tracewave: Find in Map (Ctrl+F in the map) | Finds a function on the map by name                    |
| Tracewave: Run with Live Map              | Runs the current Python, JS or TS file with the live map |
| Tracewave: Stop Live Run                  | Stops it (the whole process tree)                       |
| Tracewave: Replay Last Run                | Replays the last run                                    |
| Tracewave: Save Last Run as Recording…    | Saves the last run as `.tracewave.jsonl`                |
| Tracewave: Open Recording…                | Replays a saved recording                               |
| Tracewave: Close Replay                   | Back to the workspace map                               |
| Tracewave: Compare Recordings…            | Marks what changed between two runs                     |
| Tracewave: Close Comparison               | Back to the workspace map                               |

## Settings

| Setting                       | Default            | Description                                                      |
| ----------------------------- | ------------------ | ---------------------------------------------------------------- |
| `tracewave.include`           | common source types | Glob of the files to map                                        |
| `tracewave.exclude`           | build and venv folders | Globs left off the map (on top of `files.exclude`)          |
| `tracewave.maxFiles`          | `2000`             | The most files mapped                                            |
| `tracewave.expandAllBelow`    | `150`              | Open fully expanded up to this many functions                    |
| `tracewave.followActive`      | `true`             | While debugging, centre the map on the paused function           |
| `tracewave.pythonPath`        | `""`               | Python for live mode (default: the Python extension's interpreter, else `py -3` / `python3`) |
| `tracewave.nodePath`          | `""`               | Node.js for live mode on JavaScript and TypeScript (default: `node`) |
| `tracewave.liveMode`          | `"counts"`         | `counts` counts every call but samples stacks and time; `exact` also follows and times every call (about 3× slower on Python); `sampled` samples everything (fastest, estimates) |
| `tracewave.liveLineHighlight` | `true`             | Highlight the running line during a live run                     |
| `tracewave.recordRuns`        | `true`             | Keep the last run for replay and saving                          |
| `tracewave.stuckSeconds` | `3` | Mark a function **stuck?** after this many seconds without progress (0: off) |
| `tracewave.loopSeconds` | `10` | Mark a function **looping?** after this long in one loop that calls nothing new (0: off) |

## How it works

- **The map** comes from the language servers you already have: document symbols for the
  functions and call hierarchy for the calls (TypeScript and JavaScript work out of the box).
  Python files are mapped even without a language server, by a bundled mapper that reads them
  with Python's own parser and matches calls by name. The map is cached per file and updated on
  save.
- **Debug mode** watches the Debug Adapter Protocol messages between VS Code and the debugger, so
  it works with any debug adapter. Open the map before you start debugging.
- **Live mode** runs your program with a small tracer written in standard-library Python
  (`sys.monitoring` on 3.12+, `sys.setprofile` before). It sends call stacks and counts 30 times a
  second to the extension over a local socket. JavaScript and TypeScript run under Node with a
  preloaded tracer that watches the program from a worker thread through Node's inspector: CPU
  profile samples give the stack (even while the event loop is blocked), V8's precise coverage
  gives exact call counts, and exceptions are caught as they are thrown. The program itself is
  not changed.

## Limitations

- Live mode covers Python and JavaScript/TypeScript (Node). Other languages work in debug mode.
- Tracing has a cost. By default (`tracewave.liveMode: counts`) every call is counted exactly
  (and, on Python 3.12+, every exception seen), while stacks and times come from samples: code
  that is mostly calls to tiny functions of your own runs about 4× slower on Python 3.12+ (about
  6× on 3.9–3.11) and about 5× slower on Node (exact call counts keep V8 from inlining); code
  that spends its time in the standard library, C extensions or I/O runs at close to full speed
  (about 1.2× on 3.12+). Calls shorter than a few milliseconds rarely show on the stack, and
  their time is estimated.
  Set it to `exact` to follow every call on the stack and time each one exactly: the same
  call-heavy code then runs about 12× slower on Python 3.12+ (17× on 3.9–3.11). On Node,
  `exact` is the same as `counts`.
  For long or heavy runs, set `tracewave.liveMode` to `sampled`: Tracewave then looks at the
  running code a few hundred times a second instead of hooking every call, and the same code
  runs at about 1.5× on Python and 1.5–2× on Node. The map, stacks and Slowest list still work,
  but call counts and times are estimates: calls shorter than a few milliseconds can be missed,
  back-to-back calls of the same function can count as one, and only uncaught exceptions are
  reported (Python). On Node, sampled call counts are rough (V8 sometimes leaves frames out of a
  sample, so one call can count as two or three); its times are the reliable part. The map's run
  badge says **sampled**.
- On Node, the running stack is sampled every 100 ms, so very short calls may never show on the
  stack (their call counts are always exact). Worker threads of your program are not traced.
- Live runs use a VS Code terminal that is not a real TTY: `isatty()` is false, so programs
  print without colours, and full-screen terminal programs won't work.
- In very large maps (more than 40 connected files) files are packed in a grid, and call lines
  there are drawn directly instead of routed around other files. Dragging a function also turns
  its routed lines back into plain ones (the route was planned for the old position); **Lay out again**
  in the toolbar routes them again.
- Calls the language server can't resolve (dynamic dispatch, callbacks) are missing from the
  static map until they happen at runtime; then they appear as dashed edges.

## Privacy

Everything stays on your machine. The tracer talks only to `127.0.0.1`, on a random port, with a
random token for each run. Tracewave sends no telemetry.

## Development

Requires Node.js 20.19+ and Python 3.9+.

```sh
npm ci
npm run build
npm test
```

Press **F5** in VS Code to open an Extension Development Host. Conventions and every command are
in `CLAUDE.md` in the repository; the build plan is in `PLAN.md`.

## License

MIT
