# Project memory
Shared memory for this folder. Before editing anything in `.project-memory/`, read `.project-memory/RULES.md`.
Asked about the project's past? If the answer isn't below or in a topic file, search `.project-memory/history/` for the key words before saying it isn't recorded.

## Overview
Tracewave: VS Code extension ("See your code run"): project call map + live execution glow. TS + esbuild, Svelte 5 + Cytoscape webview, stdlib Python tracer in `python/`. Conventions and commands: `CLAUDE.md`; full plan: `PLAN.md` (repo root).

## Current work
- Goal: publish 0.1.0 with the transit-map redesign.
- Plan: `.project-memory/PLAN.md`, step 5 (publishing); step 14 checklist partly done.
- Done: steps 0-18; redesign pushed (0a017fa). Linux CI + Node timing fixes pushed (654686e), CI green on Windows and Linux.
- In progress: nothing.
- Next: 1. user creates a publisher; put its ID in package.json, `npm run package`, user uploads the .vsix 2. user commits and pushes `media/demo.gif` + README (before publishing, or the Marketplace image is broken) 3. remaining checks in `handoff.md`
- Blockers / open questions: publisher ID (package.json has the placeholder `tracewave`); activate on debug start?
- Updated: 2027-01-01, Claude

## Rules & gotchas
- Development happens on Windows 11 (not Fedora); Linux support is checked only by CI.
- The train is drawn on an overlay canvas; never restyle Cytoscape per frame (2-4 fps on 2,100 nodes vs 60 fps).
- Commands, conventions and gotchas live in `CLAUDE.md`; don't duplicate them here.
- Python test override env var is `TRACEWAVE_PYTHON` (this machine has a `PYTHON` env var pointing at a folder).

## Topics
- `handoff.md`: what is left: F5 checklist, commit, publishing, known limitations.
- `PLAN.md`: the build plan; read before starting or finishing a step.
- `history/`: what happened and why, one file per day; `history/SUMMARY.md` is one line per month. Search it, don't read it all (see RULES.md).
