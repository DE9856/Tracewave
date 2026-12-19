# Project memory
Shared memory for this folder. Before editing anything in `.project-memory/`, read `.project-memory/RULES.md`.
Asked about the project's past? If the answer isn't below or in a topic file, search `.project-memory/history/` for the key words before saying it isn't recorded.

## Overview
Tracewave: VS Code extension ("See your code run"): project call map + live execution glow. TS + esbuild, Svelte 5 + Cytoscape webview, stdlib Python tracer in `python/`. Conventions and commands: `CLAUDE.md`; full plan: `PLAN.md` (repo root).

## Current work
- Goal: phase 5 (polish + publish) built; user to check with F5.
- Plan: `.project-memory/PLAN.md`, step 5 of 5 (last)
- Done: phases 0-4 committed (last 713d40d); phase 5 uncommitted: heatmap, thread colours + legend, filters, record/replay, icon/README/vsix. 71 unit, 17 py, 10 integration.
- In progress: nothing running. Phase 5 uncommitted (user commits).
- Next: 1. user F5 check (heatmap, legend, filters, Replay last run, save/open recording) 2. user commits phase 5 3. user: demo GIF, publisher ID + repository URL into package.json, then vsce/ovsx publish.
- Blockers / open questions: publisher ID; GitHub repository URL; activate on debug start? (debug mode needs the map opened first); sampling mode for lower overhead (later).
- Updated: 2026-12-19, Claude

## Rules & gotchas
- Development happens on Windows 11 (not Fedora); Linux support is checked only by CI.
- Activity glow is drawn on an overlay canvas; never restyle Cytoscape per frame (2-4 fps on 2,100 nodes vs 60 fps).
- Commands, conventions and gotchas live in `CLAUDE.md`; don't duplicate them here.
- Python test override env var is `TRACEWAVE_PYTHON` (this machine has a `PYTHON` env var pointing at a folder).

## Topics
- `PLAN.md`: the build plan; read before starting or finishing a step.
- `history/`: what happened and why, one file per day; `history/SUMMARY.md` is one line per month. Search it, don't read it all (see RULES.md).
