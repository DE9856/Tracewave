# Changelog

## 0.1.0

First release.

### The map

- Your project as a transit map: files are coloured lines and functions are stations. In larger
  projects, folders are lines and files are stations, and a file opens to show its functions.
- A train rides from call to call as the code runs and lights the line behind it.
- One sentence under the map says what is happening, and one **More** menu holds the tools: find a
  function, slowest functions, compare two runs, replay, only what ran, choose a folder.
- Light, dark and high-contrast themes; no travelling train when the system asks for reduced motion.
- Functions and calls come from your language servers and are updated on save. Python files are
  mapped even without one.

### Running code

- **Debug mode** for any debug adapter: the paused call stack lights up and the map follows it.
- **Run with Live Map** for Python 3.9+, and for JavaScript and TypeScript on Node.js 18+
  (TypeScript needs 22.18+). Nothing to install, and no change to your program. The running line is
  highlighted in the editor.
- Three ways to watch a live run (`tracewave.liveMode`): `counts` (the default: exact call counts,
  sampled times), `exact` (every call followed and timed) and `sampled` (fastest, estimates).
- **Exceptions**: the function that failed turns red, and the sentence names the error.
- **Stuck and looping code**: a warning with a button to the code when a function makes no progress
  for 3 seconds (`tracewave.stuckSeconds`), or keeps looping for 10 (`tracewave.loopSeconds`).
- **Slowest functions**: where a live run spent its time.

### Recordings

- Replay the last run with a timeline: play, pause, scrub and change the speed.
- Save a run as `.tracewave.jsonl` and open it later, even after the code has changed.
- Compare two runs: what started failing, what ran only once, and what got slower or faster.
  Renamed and moved functions are matched with their old name.
