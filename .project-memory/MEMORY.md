# Project memory
Shared memory for this folder. Before editing anything in `.project-memory/`, read `.project-memory/RULES.md`.
Asked about the project's past? If the answer isn't below or in a topic file, search `.project-memory/history/` for the key words before saying it isn't recorded.

## Overview
Tracewave: VS Code extension ("See your code run"): project call map + live execution glow. TS + esbuild, Svelte 5 + Cytoscape webview, stdlib Python tracer in `python/`. Conventions and commands: `CLAUDE.md`; full plan: `PLAN.md` (repo root).

## Current work
- Goal: get the uncommitted work (phase 5 + improvements, PLAN steps 6-13) checked by the user and committed.
- Plan: `.project-memory/PLAN.md`, step 14 of 14 (user F5 check + commit)
- Done: phases 0-4 committed (last 713d40d). Uncommitted but finished: phase 5 + HUD redesign + steps 6-13 (Node live, exception names, stuck file:line, routing, Find, timing, compare, sampled/counts modes; liveMode default `counts`). 119 unit, 22 py, integration green; vsix 408 KB.
- In progress: nothing.
- Next: follow `.project-memory/handoff.md`: 1. user's F5 check (checklist there) 2. fix findings 3. commit when asked (ask: per step or one) 4. user pushes, CI = first Linux run.
- Blockers / open questions: publisher ID; GitHub repository URL; activate on debug start?
- Updated: 2026-12-19, Claude (session end)

## Rules & gotchas
- Development happens on Windows 11 (not Fedora); Linux support is checked only by CI.
- Activity glow is drawn on an overlay canvas; never restyle Cytoscape per frame (2-4 fps on 2,100 nodes vs 60 fps).
- Commands, conventions and gotchas live in `CLAUDE.md`; don't duplicate them here.
- Python test override env var is `TRACEWAVE_PYTHON` (this machine has a `PYTHON` env var pointing at a folder).

## Topics
- `handoff.md`: what is left: F5 checklist, commit, publishing, known limitations.
- `PLAN.md`: the build plan; read before starting or finishing a step.
- `history/`: what happened and why, one file per day; `history/SUMMARY.md` is one line per month. Search it, don't read it all (see RULES.md).
