# Project memory
Shared memory for this folder. Before editing anything in `.project-memory/`, read `.project-memory/RULES.md`.
Asked about the project's past? If the answer isn't below or in a topic file, search `.project-memory/history/` for the key words before saying it isn't recorded.

## Overview
Tracewave: VS Code extension ("See your code run"): project call map + live execution glow. TS + esbuild, Svelte 5 + Cytoscape webview, stdlib Python tracer in `python/`. Conventions and commands: `CLAUDE.md`; full plan: `PLAN.md` (repo root).

## Current work
- Goal: phase 0 done and verified in VS Code; phase 1 next, after the user approves.
- Plan: `.project-memory/PLAN.md`, step 1 of 5 next (phase 0 done)
- Done: scaffold (2026-12-19): build, lint, 11 unit + 2 Python + 1 integration test pass on Windows; `vsce ls` clean.
- In progress: nothing. Git initialised by the user (2026-12-19), files staged, no commits yet.
- Next: 1. user: `git add -A` and first commit 2. phase 1 (webview + Cytoscape) when the user says go.
- Blockers / open questions: publisher ID (phase 5).
- Updated: 2026-12-19, Claude

## Rules & gotchas
- Development happens on Windows 11 (not Fedora); Linux support is checked only by CI.
- Commands, conventions and gotchas live in `CLAUDE.md`; don't duplicate them here.
- Python test override env var is `TRACEWAVE_PYTHON` (this machine has a `PYTHON` env var pointing at a folder).

## Topics
- `PLAN.md`: the build plan; read before starting or finishing a step.
- `history/`: what happened and why, one file per day; `history/SUMMARY.md` is one line per month. Search it, don't read it all (see RULES.md).
