# Project memory
Shared memory for this folder. Before editing anything in `.project-memory/`, read `.project-memory/RULES.md`.
Asked about the project's past? If the answer isn't below or in a topic file, search `.project-memory/history/` for the key words before saying it isn't recorded.

## Overview
Tracewave: VS Code extension ("See your code run"): project call map + live execution glow. TS + esbuild, Svelte 5 + Cytoscape webview, stdlib Python tracer in `python/`. Conventions and commands: `CLAUDE.md`; full plan: `PLAN.md` (repo root).

## Current work
- Goal: phase 4 (Python live mode) built; user to check with F5.
- Plan: `.project-memory/PLAN.md`, step 2 of 5 next
- Done: phases 0-3 committed (last cdeefbb); phase 4 + built-in Python ast mapper (uncommitted): 55 unit, 17 py, 9 integration.
- In progress: nothing running. Phase 4 uncommitted (user commits).
- Next: 1. user F5 check: map fills via built-in mapper (~25 s), live glow on main.py and py-threads 2. user commits phase 4 3. phase 5 when the user says go.
- Blockers / open questions: overhead target (6-8x on call loops vs sampling mode); activate on debug start?; publisher ID. (User's Pylance gives no symbols; built-in mapper covers it.)
- Updated: 2026-12-19, Claude

## Rules & gotchas
- Development happens on Windows 11 (not Fedora); Linux support is checked only by CI.
- Activity glow is drawn on an overlay canvas; never restyle Cytoscape per frame (2-4 fps on 2,100 nodes vs 60 fps).
- Commands, conventions and gotchas live in `CLAUDE.md`; don't duplicate them here.
- Python test override env var is `TRACEWAVE_PYTHON` (this machine has a `PYTHON` env var pointing at a folder).

## Topics
- `PLAN.md`: the build plan; read before starting or finishing a step.
- `history/`: what happened and why, one file per day; `history/SUMMARY.md` is one line per month. Search it, don't read it all (see RULES.md).
