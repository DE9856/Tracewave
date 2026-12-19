# Changelog

## 0.1.0

First release.

- **Project map** from the language servers (functions and calls), cached per file and updated
  on save; file-level view for large projects with expand on demand. Python files are mapped even
  without a language server.
- **Debug mode** for any debug adapter: the paused call stack lights up and the map follows it.
- **Live mode** for Python 3.9+: **Run with Live Map** runs a file with a bundled stdlib tracer
  and animates the map while it runs; the running line is highlighted in the editor.
- **Heatmap** of call counts, **thread colours** with a legend.
- **Filters**: one folder, or only what ran.
- **Recordings**: replay the last run with a timeline (play, pause, scrub, speed), save it as
  `.tracewave.jsonl` and open it later.
