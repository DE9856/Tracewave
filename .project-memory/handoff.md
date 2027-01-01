# Handoff: what is left (updated 2027-01-01)

Steps 0-13 are committed (0948df9). The transit-map redesign (steps 15-18) is staged for the user to commit.

## 1. User's F5 check (step 18)
So far only automated tests and headless browser pictures have checked it. In the Extension
Development Host (F5 "Run Extension"), on test/fixtures/py-basic, test/fixtures/node-live and a big project:
- Run with Live Map on a `.py` and a `.js` file: the train rides, the lines behind it light up.
- Debug with breakpoints: each step is a ride; the sentence gives the paused line.
- Big project: folders are lines; click a file, "Show its functions", "All files".
- A file that raises: red names, the sentence names the exception, "Go to" and "Replay" work.
- A file that loops or blocks: dashed yellow ring and a sentence with the line.
- More menu, Ctrl+F, Slowest functions, Compare two runs, Replay slider and speeds.
- Light and high-contrast themes; a narrow panel.
- One run with `tracewave.liveMode: sampled` (the sentence says "called about N times").
The user had a first look (2027-01-01) and it worked; the full list is not confirmed.

## 2. Commit (user asks; Claude commits locally, never pushes)
Ask: one commit per PLAN step, or one big commit. Conventional Commits, attribution lines per the
session's instructions. Then the user pushes; CI is the first Linux run (never tested on Linux).

## 3. Before publishing (user)
Publisher ID is `DE9856` (the repository URL is set, `--allow-missing-repository` dropped;
README images are allowed once pushed); demo GIF done (`media/demo.gif`, push it first); `vsce publish` /
`ovsx publish` with the user's accounts. Open decision: activate on debug start? (now debug
highlighting needs the map opened first).

## Known limitations (documented in README; not fixed, fine for 0.1)
- Node: no source maps; program's worker threads and child processes are not traced; pause on every
  throw makes exception-heavy code slower.
- Python 3.9-3.11 sees only uncaught exceptions (3.12+ sees every unwound frame).
- A function with several callers is drawn on one caller's line; the files map shows only links between folders.
- Compare uses one run of each (timing noise); rename pairing is a heuristic.
- Find in Map searches names and paths only.
- Sampled mode counts are estimates; Node sampled counts are rough (V8 drops frames from samples).
