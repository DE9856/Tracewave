# Plan: build Tracewave (VS Code extension, see `PLAN.md` at repo root for full detail)
Created 2026-12-19 · Updated 2026-12-19

## Steps
- [x] 0. Scaffold: TS + esbuild + Svelte 5, "Tracewave: Open Map" panel with ready/init handshake, tests, CI; done when build/lint/test pass and F5 shows "connected"
- [x] 1. Webview: Cytoscape + fcose, hardcoded graph, click-to-open, demo activity glow/fade
- [x] 2. Static map from language servers (symbols + call hierarchy), file-level view, per-file cache (verified by the user 2026-12-19)
- [x] 3. Debug mode via DAP tracker (stack → nodes, glow, follow activeStackItem) (verified by the user 2026-12-19)
- [x] 4. Live mode for Python (stdlib tracer, TCP + token, Pseudoterminal launcher) (committed 713d40d, with the built-in Python mapper)
- [ ] 5. Polish: heatmap, record/replay timeline, thread colours, publish (vsce + ovsx) (5.1-5.4 done + packaging 2026-12-19; user: F5 check, GIF, publisher ID, repo URL, publish)

## Constraints and decisions
- Repo root = this folder; user does git init and all GitHub work, Claude never pushes.
- Webview UI in Svelte 5 (chosen over plain TS); Cytoscape owns graph elements, never Svelte state.
- Python live mode supports 3.9+ (sys.monitoring on 3.12+, setprofile fallback).
- Live runs: child process + Pseudoterminal. Runtime events resolve to nodes by file + line.
- Ask before starting each phase (user says "go").

## Open questions
- Publisher ID / marketplace name availability (phase 5).
