# Plan: build Tracewave (VS Code extension, see `PLAN.md` at repo root for full detail)
Created 2026-12-19 · Updated 2026-12-19

## Steps
- [x] 0. Scaffold: TS + esbuild + Svelte 5, "Tracewave: Open Map" panel with ready/init handshake, tests, CI; done when build/lint/test pass and F5 shows "connected"
- [ ] 1. Webview: Cytoscape + fcose, hardcoded graph, click-to-open, demo activity glow/fade
- [ ] 2. Static map from language servers (symbols + call hierarchy), file-level view, per-file cache
- [ ] 3. Debug mode via DAP tracker (stack → nodes, glow, follow activeStackItem)
- [ ] 4. Live mode for Python (stdlib tracer, TCP + token, Pseudoterminal launcher)
- [ ] 5. Polish: heatmap, record/replay timeline, thread colours, publish (vsce + ovsx)

## Constraints and decisions
- Repo root = this folder; user does git init and all GitHub work, Claude never pushes.
- Webview UI in Svelte 5 (chosen over plain TS); Cytoscape owns graph elements, never Svelte state.
- Python live mode supports 3.9+ (sys.monitoring on 3.12+, setprofile fallback).
- Live runs: child process + Pseudoterminal. Runtime events resolve to nodes by file + line.
- Only phase 0 approved so far; ask before starting phase 1.

## Open questions
- Publisher ID / marketplace name availability (phase 5).
