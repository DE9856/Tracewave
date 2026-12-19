# Project memory
Shared memory for this folder. Before editing anything in `.project-memory/`, read `.project-memory/RULES.md`.
Asked about the project's past? If the answer isn't below or in a topic file, search `.project-memory/history/` for the key words before saying it isn't recorded.

## Overview
Tracewave: VS Code extension ("See your code run"): project call map + live execution glow. TS + esbuild, Svelte 5 + Cytoscape webview, stdlib Python tracer in `python/`. Conventions and commands: `CLAUDE.md`; full plan: `PLAN.md` (repo root).

## Current work
- Goal: phase 2 (static map of the real workspace) built; user to check with F5.
- Plan: `.project-memory/PLAN.md`, step 2 of 5 next
- Done: phase 0 (e29e11d); phase 1 (6d0a2ef); phase 2 code + tests (uncommitted): 36 unit, 2 py, 5 integration.
- In progress: nothing running. Phase 2 uncommitted (user commits).
- Next: 1. user F5 check: map of a real folder (with Python ext), Refresh/Reveal commands, ~300-file timing 2. user commits 3. phase 3 (debug mode) when the user says go.
- Blockers / open questions: publisher ID (phase 5).
- Updated: 2026-12-19, Claude

## Rules & gotchas
- Development happens on Windows 11 (not Fedora); Linux support is checked only by CI.
- Activity glow is drawn on an overlay canvas; never restyle Cytoscape per frame (2-4 fps on 2,100 nodes vs 60 fps).
- Commands, conventions and gotchas live in `CLAUDE.md`; don't duplicate them here.
- Python test override env var is `TRACEWAVE_PYTHON` (this machine has a `PYTHON` env var pointing at a folder).

## Topics
- `PLAN.md`: the build plan; read before starting or finishing a step.
- `history/`: what happened and why, one file per day; `history/SUMMARY.md` is one line per month. Search it, don't read it all (see RULES.md).
