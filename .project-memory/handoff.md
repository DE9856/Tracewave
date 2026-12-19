# Handoff: what is left (2026-12-19)

All building work in `PLAN.md` steps 6-13 is done and passing (lint, 119 unit, 22 py on 3.11 + 3.12,
integration 7+3+2 with TRACEWAVE_PERF, vsix 26 files 408 KB). Nothing since 713d40d is committed.

## 1. User's F5 check (step 14)
Only automated tests, headless screenshots and one Chrome drag have checked this so far. Try in the
Extension Development Host (F5 "Run Extension"), on test/fixtures/py-basic and test/fixtures/node-live:
- Run with Live Map on a `.py` file and on a `.js` file (default liveMode is now `counts`).
- Slowest panel (clock button) and its "Heatmap by time" switch; hover a function for total/own time.
- Ctrl+F in the map (Find in Map); Enter jumps to the function.
- A file that raises: `! ValueError` badge beside the chip, message in the tooltip.
- A file that loops/blocks: stuck badge `file:line`, click opens the line.
- Drag a function on a busy map: its routed lines turn plain; "Lay out again" routes them again.
- Save a recording, rename a function, run again, Compare (toolbar button): `↷ renamed` row.
- One run with `tracewave.liveMode: sampled` (badge says sampled) and one with `exact`.
Fix what the user reports before committing.

## 2. Commit (user asks; Claude commits locally, never pushes)
Ask: one commit per PLAN step, or one big commit. Conventional Commits, attribution lines per the
session's instructions. Then the user pushes; CI is the first Linux run (never tested on Linux).

## 3. Before publishing (user)
Publisher ID; `repository` URL in package.json (then drop `--allow-missing-repository` from
`npm run package` and README images become allowed); demo GIF for README; `vsce publish` /
`ovsx publish` with the user's accounts. Open decision: activate on debug start? (now debug
highlighting needs the map opened first).

## Known limitations (documented in README; not fixed, fine for 0.1)
- Node: no source maps; program's worker threads and child processes are not traced; pause on every
  throw makes exception-heavy code slower.
- Python 3.9-3.11 sees only uncaught exceptions (3.12+ sees every unwound frame).
- Grid layout (>40 connected files) does not route call lines.
- Compare uses one run of each (timing noise); rename pairing is a heuristic.
- Find in Map searches names and paths only.
- Sampled mode counts are estimates; Node sampled counts are rough (V8 drops frames from samples).
