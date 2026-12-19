# Tracewave

**See your code run.** Tracewave draws a map of your project (files, functions and who calls
whom) and lights up the code as it executes. The running function glows, the call stack is
traced along the map, recently run functions fade out, and the running line is highlighted in
the editor.

- **Debug mode** works with any language VS Code can debug: pause at a breakpoint and the paused
  call stack lights up on the map.
- **Live mode** runs a Python program at full speed and animates the map while it runs
  (Python 3.9+, nothing to install).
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
   - Open a Python file and click **Run with Live Map** (▷ in the editor title bar). The program
     runs in a terminal while the map lights up.

When a run ends, **Replay last run** in the map's toolbar plays it back with a timeline.

## Reading the map

| On the map                      | Meaning                                          |
| ------------------------------- | ------------------------------------------------ |
| Filled box with a strong glow   | The function running right now (top of a stack)  |
| Outlined box                    | A caller further down the call stack             |
| Animated dashed edge            | The call path of the current stack               |
| Soft glow that fades out        | Ran in the last 1.5 seconds                      |
| Dashed grey edge                | A call seen only at runtime (the language server didn't report it) |
| Red tint (Heatmap on)           | Call count, on a log scale                       |

Each thread gets its own colour; the legend in the corner names them.

### Toolbar

- **Fit**, **Re-layout**, **Expand all**, **Collapse all**.
- **Heatmap**: tint functions by call count in the current or last run.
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

## Commands

| Command                                   | What it does                                            |
| ----------------------------------------- | ------------------------------------------------------- |
| Tracewave: Open Map                       | Shows the map                                           |
| Tracewave: Refresh Map                    | Maps every file again, ignoring the cache               |
| Tracewave: Reveal in Map                  | Centres the function at the cursor on the map           |
| Tracewave: Run with Live Map              | Runs the current Python file with the live map          |
| Tracewave: Stop Live Run                  | Stops it (the whole process tree)                       |
| Tracewave: Replay Last Run                | Replays the last run                                    |
| Tracewave: Save Last Run as Recording…    | Saves the last run as `.tracewave.jsonl`                |
| Tracewave: Open Recording…                | Replays a saved recording                               |
| Tracewave: Close Replay                   | Back to the workspace map                               |

## Settings

| Setting                       | Default            | Description                                                      |
| ----------------------------- | ------------------ | ---------------------------------------------------------------- |
| `tracewave.include`           | common source types | Glob of the files to map                                        |
| `tracewave.exclude`           | build and venv folders | Globs left off the map (on top of `files.exclude`)          |
| `tracewave.maxFiles`          | `2000`             | The most files mapped                                            |
| `tracewave.expandAllBelow`    | `150`              | Open fully expanded up to this many functions                    |
| `tracewave.followActive`      | `true`             | While debugging, centre the map on the paused function           |
| `tracewave.pythonPath`        | `""`               | Python for live mode (default: the Python extension's interpreter, else `py -3` / `python3`) |
| `tracewave.liveLineHighlight` | `true`             | Highlight the running line during a live run                     |
| `tracewave.recordRuns`        | `true`             | Keep the last run for replay and saving                          |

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
  second to the extension over a local socket.

## Limitations

- Live mode is Python only. Other languages work in debug mode.
- Tracing has a cost: code that is mostly calls to tiny functions of your own runs about 7–8×
  slower on Python 3.12+ (about 12× on 3.9–3.11); code that spends its time in the standard
  library or C extensions runs at close to full speed.
- Live runs use a VS Code terminal that is not a real TTY: `isatty()` is false, so programs
  print without colours, and full-screen terminal programs won't work.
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
