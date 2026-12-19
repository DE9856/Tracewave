# Tracewave

**See your code run.** Tracewave draws an interactive map of your project (files, functions, who
calls whom) and lights up the code that is running, as it runs: the active function glows, recently
run functions fade out, and the running line is highlighted in the editor.

- **Debug mode** works with any language VS Code can debug.
- **Live mode** traces Python programs at full speed (Python 3.9+, nothing to install).

> Status: early development (phase 0 of 5: scaffold). See [PLAN.md](PLAN.md).

## Development

Requires Node.js 20.19+ and Python 3.9+.

```sh
npm ci
npm run build
npm test
```

Press **F5** in VS Code to open an Extension Development Host, then run **Tracewave: Open Map**.
Conventions and every command are listed in [CLAUDE.md](CLAUDE.md).

## License

MIT
