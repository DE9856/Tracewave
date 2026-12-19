# Tracewave: plan
"See your code run": a VS Code extension that maps a project and lights up the code that is running.
Created 2026-12-19. Conventions: `CLAUDE.md`. Tick boxes here as tasks finish.


## 1. Goal and differentiation
One VS Code panel that shows **both** the project-wide structure **and** where execution is right now.
- vs **CoGraph / Crabviz**: those are static only; Tracewave adds execution glow.
- vs **CallFlow Tracer**: that is Python-only and draws whole-run graphs; Tracewave shows the *current* position on a project map, plus debug mode for any language.
- vs **FlowScope Tracer**: that is a runtime graph only; Tracewave adds the project map, live glow with fade, DAP mode and editor line highlight. Install FlowScope and study it before phase 2.

## 2. Architecture (refinements to the decided design, marked ★)

```
Language servers ─► StaticMapper ─┐
DAP messages ─────► DebugTracker ─┼─► Core (GraphStore + Resolver + ActivityTracker + Throttle 30 Hz)
Python tracer ─TCP► LiveServer ───┘        │                                   │
                                           ▼                                   ▼
                                Webview (Svelte + Cytoscape)          Editor decorations
```

1. **Static mapper**: `executeDocumentSymbolProvider`, then `prepareCallHierarchy` and `provideOutgoingCalls` for each function.
   - ★ Handle both return shapes (nested `DocumentSymbol[]` and flat `SymbolInformation[]`).
   - ★ Run with limited concurrency (4), cancellation and progress. Persist a per-file cache in `context.storageUri`, keyed by mtime and size. Retry with backoff while the language server is still indexing (an empty result in the first seconds).
   - ★ The initial view is file level: file nodes plus aggregated file→file edges with weights. Functions load when a file is expanded.
   - Call targets outside the workspace are recorded as external and hidden by default.
2. **Debug tracker** (`registerDebugAdapterTrackerFactory('*')`):
   - ★ Match each `stackTrace` response to its request through `onWillReceiveMessage` and `request_seq`, which gives the threadId and startFrame. VS Code pages frames: it fetches the top frame first and the rest later.
   - ★ Clear state on `continued`, `terminated` and `exited`. Key state by `session.id`. Follow the user's chosen thread and frame through `vscode.debug.activeStackItem`.
   - ★ Skip frames that have only a `sourceReference` and no path.
3. **Live tracer** (stdlib only, `python -m tracewave_tracer [-m module | script] args…`):
   - ★ Events: PY_START and PY_RESUME push; PY_RETURN, PY_YIELD and PY_UNWIND pop. Without UNWIND and YIELD the stack breaks on exceptions, generators and async code.
   - ★ Take a free tool id instead of hard-coding PROFILER_ID. Return DISABLE only where an event allows it; filter by hand where it doesn't.
   - ★ Project filter: use `TRACEWAVE_ROOT` (not the cwd), with normcase and realpath; exclude any `site-packages`/`dist-packages`, a venv inside the workspace, and the tracer itself. Cache the decision per code object.
   - ★ Each code object is announced once (`code` message with id, file, qualname, firstlineno). After that, events refer to it by a small integer id.
   - ★ The tracer keeps exact per-thread stacks and call counts, and sends them in every batch. The raw event list is capped at 2000 per batch, with a `dropped` count. Tight loops therefore can't flood the socket, and stacks stay correct.
   - ★ Running line in live mode: at each flush (30 Hz) the flusher samples `sys._current_frames()` for each thread's top project frame and its line. This costs nothing per event. On non-CPython Pythons, no line is shown.
   - ★ Run the target like `python script.py`: set `sys.argv`, `sys.path[0] = dirname(script)` and `__main__`, and propagate the exit code. Flush and send `bye` at exit. If the socket fails, run untraced with a warning. **Never break the user's program.**
   - 3.9–3.11 use `sys.setprofile` + `threading.setprofile`. qualname is `co_qualname` on 3.11+; on 3.9–3.10 resolve by file + firstlineno (see Resolver).
4. **Core** (pure TS, no `vscode` import, unit-testable in plain Node):
   - `GraphStore` holds nodes, edges, a per-file index and file-level aggregation.
   - ★ `Resolver` maps (file, line) to the innermost function whose range contains the line, then falls back to qualname, then to a file-level node. Both runtime sources resolve **by file + line**, not by name, so naming differences between languages and runtimes (`<locals>`, mangled names) don't matter.
   - `ActivityTracker` holds per-thread stacks, the recent set with timestamps, counts and runtime edges (consecutive stack frames that have no static edge).
   - `Throttle` coalesces updates to at most 30 per second.
5. **Webview**: Svelte 5 for the UI around the graph (toolbar, legend, status, and later the timeline).
   - ★ **Cytoscape owns the graph elements. The graph is never Svelte reactive state** (that would be too large and too slow). Svelte runes hold UI state only.
   - Module layout (`shared/module-layout.ts`, dagre left to right; grid above 40 connected files) replaced fcose in the HUD redesign. ★ **Activity is drawn on an overlay canvas above Cytoscape** (`graph/highlight.ts`), never by restyling elements: a full Cytoscape redraw of ~6,000 elements costs 100+ ms on this machine (measured 2–4 fps), while the overlay only draws the running nodes and stack edges (60 fps on 2,100 nodes in VS Code). Edges are straight so the overlay can trace them from their endpoints. Panning uses `textureOnViewport`.
   - Colours come from `--vscode-*` CSS variables, and the map restyles when the theme changes.
   - CSP: `default-src 'none'; script-src 'nonce-X'; style-src ${cspSource}; img-src ${cspSource} data:; font-src ${cspSource}`. Svelte CSS is emitted to a file, not injected.
   - `WebviewPanelSerializer` restores the panel after a window reload.
6. **Editor decorations**: one whole-line decoration for the running line in live mode. In debug mode it is off by default, because VS Code already highlights the paused line (setting `tracewave.debugLineHighlight`).

## 3. Data model (`src/shared/model.ts`)
```ts
type NodeId = string;                       // "<posix workspace-relative path>::<qualname>" | "<path>" for files
interface MapNode { id: NodeId; kind: 'file' | 'function'; file: string; range?: [number, number]; // 0-based lines
                    parent?: NodeId; name: string; external?: boolean }
interface MapEdge { id: string; from: NodeId; to: NodeId; origin: 'static' | 'runtime'; weight?: number }
interface RunEvent { t: number; kind: 'enter' | 'return' | 'pause'; node: NodeId; thread: number; line?: number }
interface Frame { node: NodeId; line?: number }   // stack = Frame[], top first
```
Paths are always POSIX and workspace-relative inside the core. Conversion happens only at the boundaries (`core/paths.ts`), where Windows drive-letter case and case-insensitive comparison are handled.

## 4. Protocol: extension ⇄ webview (`src/shared/protocol.ts`, `PROTOCOL_VERSION = 1`)
Every message is `{ type, ...payload }`, checked by type guards on receipt.
| Direction | type | payload |
|---|---|---|
| ext→wv | `init` | `{ protocol, settings }` |
| ext→wv | `graph/reset` | `{ nodes, edges, expanded: NodeId[] }` |
| ext→wv | `graph/patch` | `{ addNodes?, removeNodes?, addEdges?, removeEdges? }` |
| ext→wv | `run/state` | `{ mode: 'idle'|'debug'|'live'|'replay'|'demo', label? }` |
| ext→wv | `activity` | `{ t, stacks: {thread, frames: NodeId[]}[], touched: {node, count}[] }` (≤30/s) |
| ext→wv | `reveal` | `{ node }` |
| wv→ext | `ready` | `{ protocol }` |
| wv→ext | `open` | `{ node }` |
| wv→ext | `expand` / `collapse` | `{ file }` |
| wv→ext | `perf` | `{ fps }`: activity frames drawn per second, about once a second while running |
| wv→ext | `log` | `{ level, msg }` |
| (phase 5) | `replay/seek`, `replay/play`, `replay/pause` | `{ t? }` |

## 5. Protocol: tracer → extension (NDJSON over TCP, one-way)
The extension listens on `127.0.0.1:0` and passes `TRACEWAVE_PORT`, ★`TRACEWAVE_TOKEN` (random, 32 bytes hex) and ★`TRACEWAVE_ROOT`. Connections without the right token, and lines over 1 MiB, are rejected.
```
{"k":"hello","v":1,"token":"…","py":"3.12.4","impl":"monitoring|setprofile","pid":1234}
{"k":"code","id":7,"file":"/abs/app.py","name":"Server.handle","line":12}
{"k":"thread","id":140213,"name":"MainThread"}
{"k":"batch","t":0.512,"ev":[[0.5011,0,7,140213],…],"dropped":0,
 "stacks":{"140213":[3,7]},"lines":{"140213":30},"counts":{"7":120}}   // ev kind: 0 enter,1 return,2 unwind
{"k":"bye","exit":0}
```

## 6. Build phases
Each phase ends demoable. One task is roughly one commit.

### Phase 0: Scaffold
- [x] 0.1 `package.json` manifest (engines `^1.90.0` for fork compatibility; command `tracewave.openMap`, category "Tracewave"; npm scripts). Written by hand, not with `yo code`, to avoid boilerplate.
- [x] 0.2 `esbuild.mjs`: bundle A builds `src/extension.ts` → `dist/extension.js` (node, cjs, external `vscode`); bundle B builds `src/webview/main.ts` → `dist/webview/main.js` + `main.css` (browser, `esbuild-svelte`, CSS emitted). Watch mode, sourcemaps in dev, minify in `--production`.
- [x] 0.3 Separate tsconfigs for extension and webview, `svelte.config.js`, ESLint flat config + typescript-eslint, Prettier, `svelte-check`.
- [x] 0.4 `MapPanel`: a single panel in ViewColumn.Beside, `localResourceRoots: [dist/webview]`, CSP + nonce. The Svelte `App` sends `ready`, the extension replies `init`, and the UI shows "connected · protocol 1".
- [x] 0.5 `.vscode/launch.json` (Run Extension, opens `test/fixtures/ts-basic`), `tasks.json` (watch), `extensions.json`. Tests are run/debugged through the recommended Extension Test Runner, which reads `.vscode-test.mjs`, instead of a launch config.
- [x] 0.6 Test harness: mocha unit tests (one for `paths.ts`), `@vscode/test-cli` integration smoke test (the command runs and the panel opens), and a `python -m unittest` placeholder.
- [x] 0.7 README stub, CHANGELOG, LICENSE (MIT), `.gitignore`, `.vscodeignore`, `.github/workflows/ci.yml` (Ubuntu + Windows; written by Claude, pushed by the user).

**Done when** `npm ci && npm run build` works on Windows (and Linux in CI); F5 opens the Extension Development Host; "Tracewave: Open Map" shows the panel with "connected"; the webview devtools show no CSP errors; `npm test` passes; `npx vsce ls` lists only `dist/`, `python/`, `media/` and the docs.

### Phase 1: Webview + hardcoded graph
- [x] 1.1 `model.ts` and `protocol.ts` with type guards, plus unit tests.
- [x] 1.2 `Graph.svelte`: Cytoscape + fcose, compound file nodes, theme-aware styles.
- [x] 1.3 The extension sends a hardcoded graph whose nodes point at real files in `test/fixtures/py-basic`.
- [x] 1.4 Clicking a function opens the file at its range (revealed in the centre, signature selected); double-clicking a file expands or collapses it.
- [x] 1.5 Highlight engine (overlay canvas), plus "Tracewave (dev): Demo Activity" and "Load Demo or Synthetic Graph" commands (dev only) that feeds fake activity at 30 Hz: active glow, ~1.5 s fade, animated stack edges.
- [x] 1.6 State restored after a window reload (serializer + `setState`: expanded files, positions, viewport).

**Done when** a click opens the right file and line; the demo on a synthetic graph of 2,000 nodes stays at 50 fps or more (`TRACEWAVE_PERF=1 npm run test:integration`, or the fps readout in the toolbar); light and dark themes are both readable; a reload restores the panel.

Result (2026-12-19): 60 fps on 2,100 nodes / 3,900 edges in VS Code 1.151 on the dev machine; click-to-open covered by an integration test; themes and expand/collapse checked in a browser harness. Restore after restart verified by the user (close the debug window, F5 again).

### Phase 2: Static map of the real workspace
- [x] 2.1 File discovery: `tracewave.include`/`tracewave.exclude` with defaults (node_modules, .venv, venv, dist, build, __pycache__, .git) on top of `files.exclude`, and a `tracewave.maxFiles` cap (default 2000) with a warning.
- [x] 2.2 Symbols become function nodes (functions, methods, constructors; classes appear only as a qualname prefix).
- [x] 2.3 Outgoing calls become edges through the Resolver; concurrency 4, cancellation, progress shown in the status bar ("Mapping 120/400").
- [x] 2.4 `map-cache.ts`: persisted per file and invalidated on save, create, delete and rename; edges from other files into a changed file are resolved again.
- [x] 2.5 File-level view with aggregated edges; expand on click; "Expand all" when the graph is under a threshold.
- [x] 2.6 Retry while the language server warms up.
- [x] 2.7 Commands "Tracewave: Refresh Map" and "Tracewave: Reveal in Map" (editor context menu).

**Done when** `fixtures/ts-basic` gives exactly the expected nodes and edges (integration test, built-in TS server); `py-basic` is correct with the Python extension installed; a real project of about 300 files maps in under 60 s the first time and under 3 s from cache; typing stays responsive during the crawl; saving one file recomputes only that file.

Phase 2 result (2026-12-19): ts-basic maps exactly (3 integration tests: nodes and edges, create/delete re-map, Reveal in Map); the webview gets every node and collapses files itself (GraphIndex), so "functions load on expand" is a view change, not a fetch. Calls resolve by callee name first, then line, so a changed callee file doesn't break callers' cached records. Language servers can answer document symbols before call hierarchy works (TypeScript does): the mapper waits for call hierarchy too and doesn't cache results recorded meanwhile. Verified by the user with F5 (py-basic with the Python extension, edit-and-save update, Reveal in Map).

### Phase 3: Debug-mode highlighting
- [x] 3.1 Tracker factory with request/response matching and stack paging.
- [x] 3.2 Lifecycle: stopped, continued, terminated and exited; several sessions at once.
- [x] 3.3 Frames mapped to nodes through the Resolver; frames inside the workspace but in an unmapped file glow at file level; external frames are listed but not drawn.
- [x] 3.4 Follow `activeStackItem`, so the map tracks the thread and frame chosen in the Call Stack view.
- [x] 3.5 Visuals: the top frame glows, the rest of the stack is dimmer, stack edges animate (runtime edges added where missing); auto-expand and pan to the active node (`tracewave.followActive`).

**Done when** an integration test with built-in js-debug on `fixtures/node-debug` (breakpoint, then step in twice) produces the expected stack nodeIds in the core; manually, stepping through `py-basic` with debugpy moves the glow, and one more language (Go or C) works.

Phase 3 result (2026-12-19): `core/debug-state.ts` (pure, 7 unit tests) tracks stopped threads per session from raw DAP traffic: stackTrace responses matched to requests by `request_seq` (paged frames merged by `startFrame`), stacks cleared on step/continue requests (adapters often send no `continued` event for those), on `continued`/`terminated`/`exited`, and when a thread exits; `allThreadsStopped` accepts stacks of threads fetched later. `extension/debug-tracker.ts` resolves frames by file + line, puts the Call Stack view's chosen thread first (starting at the chosen frame), adds dashed runtime edges where the static map has none, and centres the map on the paused function (`tracewave.followActive`). Integration test on `fixtures/node-debug` with the built-in JS debugger: breakpoint, step in twice, continue. Limits: frames in files that aren't on the map are not drawn (no file-level node is invented); the tracker starts when Tracewave activates, so open the map before starting a debug session (activation on debug start is a phase 5 decision). Verified by the user with debugpy on py-basic (another language still untried).

### Phase 4: Live mode for Python
- [x] 4.1 Tracer CLI (script or `-m`, argv and sys.path handling, exit code).
- [x] 4.2 `sys.monitoring` backend.
- [x] 4.3 `sys.setprofile` backend.
- [x] 4.4 Client: hello, token, 30 Hz flusher, caps, `_current_frames` line sampling, flush at exit, untraced fallback.
- [x] 4.5 `live/server.ts`: TCP, token, NDJSON splitter, version check.
- [x] 4.6 `live/launcher.ts`: interpreter order is `tracewave.pythonPath`, then the `python.interpreterPath` command, then `py -3` / `python3` / `python`. Spawn with env (PORT, TOKEN, ROOT, `PYTHONPATH` with the bundled `python/` prepended, `PYTHONUNBUFFERED=1`). The Pseudoterminal handles output (`\n`→`\r\n`) and input. Stop kills the process tree (`taskkill /T /F` on Windows).
- [x] 4.7 Command "Tracewave: Run with Live Map", available as an editor-title button for `.py` files, with run status in the status bar.
- [x] 4.8 Core applies batches; editor decoration on the sampled line.

**Done when** `py-basic` under the tracer gives the same stdout and exit code as without it, on 3.9, 3.11 and 3.12+, on Windows and Linux (CI); the `py-bench` overhead is measured and recorded (targets: 3× or less in a tight loop of project calls on 3.12+, 1.3× or less in stdlib-heavy code); a connection without the token is rejected; `py-threads` shows both threads' stacks; stopping mid-run leaves no orphan processes; the map visibly lights up in real time.

Phase 4 result (2026-12-19): tracer in `python/tracewave_tracer/` (recorder, filters, client, two backends, runner) with 15 Python tests run under both backends (exceptions, generators, `throw`, async, threads, `-m`, `sys.exit` codes and messages, clean tracebacks, stdlib filtering, line sampling, event cap with exact counts, untraced fallback). Extension: `core/live-session.ts`, `core/ndjson.ts`, `Resolver.resolveCode` (name first, so decorators and `<locals>` resolve; lambdas and comprehensions go to the function around them), `live/server.ts` (127.0.0.1, token compared in constant time, one connection, 1 MiB line cap), `live/launcher.ts` (Pseudoterminal, line input, Ctrl+C, `taskkill /T /F` or process-group kill), `live/python-env.ts`, `decorations.ts`. End-to-end integration test: py-basic runs live with the same output, exit 0, and every expected function seen.
Bugs found by the end-to-end test: (1) the recorder cached "not project" by `id(code)` without keeping the code object alive, so a later project function could reuse the id and never be traced; it now keeps every code object it checks. (2) The flusher swapped the counts dict under a writing thread (double counts); each thread now owns its state, and the flusher sends deltas and takes events with an atomic slice-and-delete.
Overhead (`npm run bench:py`, best of 3, Windows, includes start-up): tight project-call loop (fib 27): 3.12 monitoring 7.7x, setprofile 12-13x; stdlib-heavy: monitoring 1.0x, setprofile 1.7-1.9x. **The 3x target for call loops is not reachable in pure Python**: empty sys.monitoring callbacks alone cost 3.3x on that loop. Options for phase 5: accept, or add a sampling mode. 3.9 and Linux are covered by CI only.

Built-in Python mapper (added in phase 4, user's choice, 2026-12-19): when no language server gives symbols for `.py` files (VSCodium has no Pylance; here Pylance gave none at all), `python/tracewave_tracer/static_map.py` (stdlib `ast`) maps them: functions with ranges, calls resolved by name (local/nested, module, absolute and relative imports, `self.m()` through project base classes, `module.f()`, `Class.m()`, `obj.m()` only when the method name is unique). A file type stays on the fallback until Refresh Map. Tests: 2 Python tests, 1 unit test (output guard), py-basic integration test (no Python language server in tests): result equals the hand-written graph.

### Phase 5: Polish and publish
- [x] 5.1 Heatmap mode (call counts on a colour scale).
- [x] 5.2 Record a run to `.tracewave.jsonl` (graph snapshot + events); replay it with `Timeline.svelte` (play, pause, scrub, speed).
- [x] 5.3 Thread colours and a legend.
- [x] 5.4 Filters (by folder, "only nodes that ran") and a pass over the settings.
- [ ] 5.5 Icon, README with a GIF, marketplace metadata; `vsce package` + `ovsx publish`. The user owns the publisher accounts and runs the publish step. (Done: icon, README, changelog, metadata, `npm run package`. Left for the user: demo GIF, publisher ID, repository URL, publishing.)

Result (2026-12-19):
- Heatmap and thread colours are drawn on the overlay canvas (no Cytoscape restyle); counts live in MapHost so a reloaded panel gets them back (`heat/reset`). Heat is log-scaled, summed into collapsed files.
- Every live run, debug session and demo is recorded in memory (`tracewave.recordRuns`); the map snapshot is taken at the end so runtime edges are included. `ReplayPlayer` (core, injected clock) plays, pauses, seeks (counts before a 1.5 s trail window + the trail as entries = counts at t) and scales speed 0.25-8x. Replay shows the recording's own map; closing it restores the workspace map and the last run's counts.
- Filters: folder (depth 2) and "only what ran" in `GraphIndex.visible`; edges to hidden nodes are dropped. View options persist in webview state.
- Tests: 71 unit, 17 Python, integration: live run recorded, saved, reopened and replayed at 8x gives the same call counts as the live run.
- `npm run package` → tracewave-0.1.0.vsix (18 files, 270 KB); installs into a clean VS Code 1.151.1.

**Done when** replaying a recording reproduces the run; the `.vsix` installs and works on clean VS Code and VSCodium on both operating systems.

## 7. Testing approach
- **Unit tests** (mocha, plain Node, fast): everything in `src/core/` and `src/shared/` (Resolver, ActivityTracker, throttle, path normalisation including Windows cases, protocol guards, NDJSON splitter). These can run because the core never imports `vscode`.
- **Integration tests** (`@vscode/test-cli` + `@vscode/test-electron`): fixture workspaces in `test/fixtures/`:
  - `ts-basic` for the static map, using the built-in TS server, so it runs in CI with no extra extensions;
  - `node-debug` for debug mode, using built-in js-debug;
  - `py-basic` for static Python mapping, which needs `ms-python.python` installed through the test-cli `installExtensions` option (a local opt-in suite, skipped in CI if that is flaky);
  - live mode end to end: spawn the tracer on `py-basic` and assert on the core's activity.
- **Python** (`python -m unittest discover test/python`): tracer against a fake TCP server, covering stack correctness with exceptions, generators, async and threads, the filters, the exit code, and the untraced fallback. The CI matrix covers Python 3.9, 3.11 and 3.13.
- **Webview**: the logic (fade maths, element diffing) lives in plain TS modules with unit tests. Rendering is checked by hand, with a short checklist in `test/MANUAL.md`.
- **CI**: GitHub Actions on Ubuntu (with `xvfb-run`) and Windows. Steps: lint, `svelte-check`, build, unit, Python, integration.

## 8. Risks and mitigations
| Risk | Mitigation |
|---|---|
| Huge graph becomes a hairball or slow | Activity drawn on an overlay canvas (never restyles the graph); file-level view first, expand on demand, external code hidden, folder filter, "only nodes that ran", fcose run once and positions cached |
| Call hierarchy slow or incomplete (Pylance indexing, dynamic calls) | Background crawl with cache and progress; retries during warm-up; runtime edges fill the gaps |
| Event flood in tight loops | Tracer-side caps with exact stacks and counts; 30 Hz throttle in the core; the webview animates state, not individual events |
| Tracer overhead | DISABLE outside the project; ids interned per code object; batching; benchmark fixture tracked from phase 4; sampling mode as a later option |
| Wrong frame→node mapping | Resolve by file + line containment, fall back to the file node; unit tests with nested functions, decorators and lambdas |
| Windows vs Linux differences | Paths normalised at the boundaries; no shell-specific npm scripts (node scripts only); CI on both; tree-kill on Windows; CRLF-safe NDJSON splitter |
| Local socket hijacked by another process | Bind to 127.0.0.1 only, random token, one connection per run |
| Pseudoterminal is not a real TTY (no `isatty`, no colours) | Documented; good enough for scripts; a real PTY would need a native dependency, which we avoid |
| `sys.monitoring` tool id already taken (coverage, a debugger) | Take a free id; if none is free, fall back to setprofile and warn |
| Webview CSP vs Svelte and Cytoscape | CSS emitted to a file; Cytoscape draws on a canvas and sets styles only through CSSOM, which CSP allows; verified in phase 0 |
| Svelte major-version API changes | Pin Svelte 5; the graph logic stays in plain TS modules, so Svelte remains a thin UI layer |

## 9. Open questions
- Publisher ID and whether the marketplace name "Tracewave" is free: needed only in phase 5. MIT licence assumed.


## 10. Repo structure
```
Tracewave/                      (user runs git init here)
├── package.json                manifest (commands, settings, contributes) + npm scripts
├── esbuild.mjs                 two bundles: extension (node) and webview (browser + Svelte)
├── tsconfig.json               strict base config for src/extension, src/core, src/shared
├── tsconfig.webview.json       DOM lib, for src/webview
├── svelte.config.js            Svelte 5 settings (runes, CSS emitted to a file)
├── eslint.config.mjs · .prettierrc
├── .vscode-test.mjs            @vscode/test-cli config (one fixture workspace per suite)
├── .vscode/                    launch.json, tasks.json, extensions.json
├── .github/workflows/ci.yml    Ubuntu + Windows matrix
├── .gitignore · .vscodeignore · LICENSE · README.md · CHANGELOG.md
├── CLAUDE.md · PLAN.md
├── media/                      icon, static assets for the webview
├── scripts/                    small cross-platform node scripts (clean, bench)
├── src/
│   ├── extension.ts            activate/deactivate: wiring only
│   ├── shared/                 imported by both bundles; no vscode, no DOM
│   │   ├── model.ts            MapNode, MapEdge, RunEvent, Frame
│   │   └── protocol.ts         webview message types, guards, PROTOCOL_VERSION
│   ├── core/                   pure TS, no vscode import, unit-tested in Node
│   │   ├── graph-store.ts      nodes, edges, per-file index, file-level aggregation
│   │   ├── resolver.ts         (file, line | name) → NodeId
│   │   ├── activity.ts         per-thread stacks, recent set, counts, runtime edges
│   │   ├── throttle.ts         ~30 Hz coalescing scheduler
│   │   ├── event-bus.ts        small typed emitter
│   │   └── paths.ts            path normalisation (POSIX, drive letters, case)
│   ├── extension/              everything that imports vscode
│   │   ├── map-panel.ts        webview panel, HTML/CSP/nonce, messaging, serializer
│   │   ├── static-mapper.ts    symbol + call-hierarchy crawl
│   │   ├── map-cache.ts        per-file persisted cache
│   │   ├── debug-tracker.ts    DAP tracker factory
│   │   ├── decorations.ts      running-line decoration
│   │   ├── config.ts · log.ts  typed settings; LogOutputChannel "Tracewave"
│   │   └── live/
│   │       ├── server.ts       TCP server, token check, NDJSON splitter
│   │       ├── launcher.ts     spawn + Pseudoterminal + stop/tree-kill
│   │       └── python-env.ts   interpreter discovery
│   └── webview/
│       ├── main.ts             entry: mounts App, routes messages
│       ├── App.svelte          layout: toolbar, graph, status line
│       ├── components/         Graph.svelte (owns Cytoscape), Toolbar, Legend, Timeline (phase 5)
│       ├── graph/              cy-setup.ts (styles, layout), highlight.ts (glow/fade loop), expand.ts
│       ├── state.svelte.ts     UI-only runes state (mode, filters, selection)
│       └── vscode-api.ts       typed postMessage, getState/setState
├── python/tracewave_tracer/    shipped in the .vsix and put on PYTHONPATH by the launcher
│   ├── __init__.py · __main__.py   CLI and target runner
│   ├── client.py               socket, flusher thread, encoding, line sampling
│   ├── backend_monitoring.py   sys.monitoring (3.12+)
│   ├── backend_setprofile.py   fallback for 3.9–3.11 (not "profile.py": that name clashes with the stdlib module)
│   └── filters.py              project-root and site-packages checks
└── test/
    ├── unit/                   mocha, plain Node
    ├── integration/            test-electron suites
    ├── python/                 unittest for the tracer
    ├── fixtures/               py-basic, py-threads, py-bench, ts-basic, node-debug
    └── MANUAL.md               manual webview checklist
```
