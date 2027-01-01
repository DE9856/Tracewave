# Plan: build Tracewave (VS Code extension, see `PLAN.md` at repo root for full detail)
Created 2026-12-19 · Updated 2027-01-01 (steps 6-14 added: user's order 7,1,2,3,6,5,8,9,4)

## Steps
- [x] 0. Scaffold: TS + esbuild + Svelte 5, "Tracewave: Open Map" panel with ready/init handshake, tests, CI; done when build/lint/test pass and F5 shows "connected"
- [x] 1. Webview: Cytoscape + fcose, hardcoded graph, click-to-open, demo activity glow/fade
- [x] 2. Static map from language servers (symbols + call hierarchy), file-level view, per-file cache (verified by the user 2026-12-19)
- [x] 3. Debug mode via DAP tracker (stack → nodes, glow, follow activeStackItem) (verified by the user 2026-12-19)
- [x] 4. Live mode for Python (stdlib tracer, TCP + token, Pseudoterminal launcher) (committed 713d40d, with the built-in Python mapper)
- [x] 5. Polish: heatmap, record/replay timeline, thread colours, publish (vsce + ovsx) (5.1-5.4 done + packaging + HUD redesign with error info 2026-12-19; repo URL set and CI green 2027-01-01; GIF done; publisher DE9856; left: publish (user)) PUBLISHED 0.1.0 on the VS Code Marketplace 2027-01-01 (Open VSX optional, not done)
- [x] 6. Live mode for JavaScript/TypeScript (Node): preload + worker using the inspector (sampling stacks, precise-coverage call counts), same NDJSON protocol; done when a .js/.ts file runs with the map lit and tests pass (done 2026-12-19: 96 unit, integration green, ~5x on call-heavy code)
- [x] 7. Exception names: tracer sends type/message; badge "! ValueError", message in tooltip
- [x] 8. "stuck at file:line" in the stuck/looping hints, click opens the line
- [x] 9. Route call lines around modules instead of through chips
- [x] 10. Find a function: search box (Ctrl+F in the map) that jumps to and highlights it
- [x] 11. Time per function (total/self) from enter/return: heatmap by time + slowest list
- [x] 12. Compare two recordings (more/less/new/failed per function)
- [x] 13. Sampling mode (lower overhead) for Python live runs, and stacks-only (no coverage) for Node
- [ ] 14. User's F5 check in real VS Code, then commit (user)
- [x] 15. Simpler webview look: transit-map mockups, 3 rounds, at https://claude.ai/artifact/5Amp474buUkrZJtEAcYsBj; user approved B1 Network + train + big-project version (2027-01-01)
- [x] 16. Automatic layout, pure: `src/shared/metro` (folder lines + file stations; function tree with file colours), rides, labels, sentence; unit tests (no crossings, no gaps, labels apart)
- [x] 17. Webview rebuilt on it: track.ts (map) + train.ts (activity), StatusBar sentence + More menu, file drill-in, light/dark/high contrast, Archivo, Arcade colours; old toolbar, legend, minimap, tooltip, heatmap and dagre removed
- [x] 18. User tried the new look with F5 (first look OK 2027-01-01); the user commits it themselves

## Constraints and decisions
- Repo root = this folder; user does git init and all GitHub work, Claude never pushes.
- Webview UI in Svelte 5 (chosen over plain TS); Cytoscape owns graph elements, never Svelte state.
- Python live mode supports 3.9+ (sys.monitoring on 3.12+, setprofile fallback).
- Live runs: child process + Pseudoterminal. Runtime events resolve to nodes by file + line.
- Ask before starting each phase (user says "go").

## Open questions
- Publisher ID / marketplace name availability (phase 5).
