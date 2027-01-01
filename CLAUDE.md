# Tracewave: conventions
VS Code extension that maps a project and lights up running code. Full plan and phase checklist: PLAN.md.

## Commands (development is on Windows 11; keep everything cross-platform, Linux is covered by CI)
- npm ci                      install
- npm run build               build both bundles to dist/ (add -- --production to minify)
- npm run watch               rebuild on change (F5 uses this)
- npm run lint                ESLint + svelte-check + tsc --noEmit
- npm run test:unit           mocha unit tests (core/shared), plain Node
- npm run test:integration    @vscode/test-cli against test/fixtures (Linux CI: xvfb-run)
- TRACEWAVE_PERF=1 npm run test:integration   also runs the render-rate check (2,100-node graph + demo)
- npm run test:py             tracer tests (python/ on PYTHONPATH); pick the interpreter with TRACEWAVE_PYTHON
- npm run bench:py            tracer overhead on test/fixtures/py-bench (honours TRACEWAVE_PYTHON)
- npm run make-icon           redraw media/icon.png (scripts/make-icon.mjs, no dependencies)
- npm test                    all of the above
- npm run package             vsce package → .vsix
- F5 "Run Extension"          Extension Development Host

## Architecture rules
- src/core and src/shared never import `vscode` or touch the DOM (they must stay unit-testable).
- Only src/extension/** imports `vscode`. Only src/webview/** uses the DOM and Svelte.
- Message types live in src/shared/protocol.ts; change both sides together and bump PROTOCOL_VERSION on breaking changes.
- Inside the core, paths are POSIX and workspace-relative; convert only at the boundaries (core/paths.ts).
- Cytoscape owns the graph elements; never put nodes or edges in Svelte reactive state.
- The map is a transit map: layout is pure and in src/shared/metro (files-layout: folder = line; functions-layout:
  file = colour), drawn on a canvas below Cytoscape (graph/track.ts); Cytoscape holds invisible stations for pointing.
- Activity (the train) is drawn on the overlay canvas (src/webview/graph/train.ts). Never restyle Cytoscape elements per frame:
  every element change redraws the whole graph (100+ ms on large graphs).
- Every Disposable goes into context.subscriptions. No synchronous file I/O in the extension host.
- Log through log.ts (LogOutputChannel "Tracewave"), never console.log in the extension.

## Tracer rules (python/tracewave_tracer)
- Caches keyed by id(code) must keep the code object alive, or a freed id gets reused.
- Each traced thread writes only its own state; the flusher never swaps a container a thread may be writing.
- Registration uses an RLock: uncaught() registers codes from the user's thread while setprofile is
  still on, and the filter's own calls re-enter registration.
- Sampling backend (TRACEWAVE_MODE=sample) keeps no frame objects between samples (only ids):
  holding a frame keeps the program's locals alive. Sampled call counts are estimates.
- Test both backends locally: this machine has 3.11 (setprofile) and a uv Python 3.12 for sys.monitoring
  (TRACEWAVE_PYTHON=%APPDATA%\uv\python\cpython-3.12.13-windows-x86_64-none\python.exe).

## Node tracer rules (src/node-tracer, bundled to dist/node-tracer/*.cjs)
- preload.cjs (via `--require`) starts worker.cjs only on the main thread, then Atomics.waits for it
  at start and at exit; the inspector keeps answering during the wait. No dependencies.
- The worker needs a ref'd timer to stay alive; its console goes nowhere: warn with fs.writeSync(2).
- Script URLs are `file:` URLs, except type-stripped TypeScript (a plain path): use scriptPath().
- Disconnect the inspector session before exit, or Node prints "Waiting for the debugger…".
- Stacks-only mode (TRACEWAVE_MODE=sample) skips precise coverage and sets `--no-use-osr`: OSR code
  is attributed to the caller after a profiler restart. V8 also drops top frames from some samples,
  so a shorter stack counts as a return only after RETURN_SAMPLES samples.

## Code style
- TypeScript strict, ES2022, no `any` (use `unknown` + guards), named exports only, kebab-case file names.
- Svelte 5 runes ($state, $derived, $effect); components PascalCase.svelte; keep logic in .ts modules.
- Prettier formats everything; don't argue with it.
- Python tracer: standard library only, must run on 3.9+ (no match, no runtime `X | Y`; use
  `from __future__ import annotations`). It must never crash or alter the user's program: catch, warn on stderr, continue.

## Dependencies
- Runtime (bundled into the webview): cytoscape. Nothing else without asking the user first.
- Font: Archivo (OFL, latin subset) in media/fonts, bundled by esbuild's file loader next to main.css.

## Gotchas
- TypeScript is pinned to ~6.0: typescript-eslint does not support TS 7 yet.
- vsce rejects relative links and images in README.md (even inside HTML comments) until package.json has a
  `repository`; `npm run package` passes --allow-missing-repository until then.
- Run state drives recording: MapHost starts a recording on idle → live/debug/demo and keeps it on → idle.
  Replay mode is never recorded.
- Unit and integration tests are bundled by `node esbuild.mjs --tests` into out/test (cleared first), then run by mocha / vscode-test.
- Integration tests for a fixture live in test/integration/<fixture>/; .vscode-test.mjs runs one VS Code per fixture.
  Extensions are disabled there, so only built-in language servers (TypeScript) produce a static map.
- `vscode.executeDocumentSymbolProvider` returns objects that are both DocumentSymbol and SymbolInformation:
  test for `children`, not `location`, or you lose the name position call hierarchy needs.
- .vscodeignore is an allow-list; vsce applies "!" lines after all ignores, so keep them precise.
- `.gitattributes` forces LF (core.autocrlf is on here; Prettier expects LF).
- Integration tests download VS Code into .vscode-test/ (gitignored, a few hundred MB).

## Testing
- New core logic comes with unit tests. Bugs get a regression test first.
- Fixture projects live in test/fixtures/; integration tests open them as workspaces.

## Git
- The user runs git init and does everything on GitHub (remotes, pushes, PRs). Claude commits locally only when asked, and never pushes.
- Conventional Commits: feat(core): …, fix(tracer): …, test(...), docs, chore, refactor. Scopes:
  core, webview, static, debug, live, tracer, build, docs.
- One PLAN.md task ≈ one commit; tick the box in PLAN.md in the same commit.
