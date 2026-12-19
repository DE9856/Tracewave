// Loaded with `node --require <this> script.js` by "Run with Live Map". On the main thread it
// starts the tracer worker and waits (briefly) until profiling runs, so even a script that
// finishes in a few milliseconds is seen; at exit it waits for the worker's last batch.
// Worker threads of the user's program load this too (execArgv is inherited): they do nothing.

import { writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { isMainThread, Worker } from 'node:worker_threads';
import type { TracerConfig } from './worker';

const START_WAIT_MS = 3000;
const EXIT_WAIT_MS = 1500;

function startTracer(): void {
  const port = Number(process.env['TRACEWAVE_PORT']);
  const token = process.env['TRACEWAVE_TOKEN'] ?? '';
  if (!Number.isInteger(port) || port <= 0) return;
  const flag = new Int32Array(new SharedArrayBuffer(8));
  const config: TracerConfig = {
    port,
    token,
    root: process.env['TRACEWAVE_ROOT'] ?? process.cwd(),
    skip: [dirname(__filename)],
    sample: process.env['TRACEWAVE_MODE'] === 'sample',
    flag,
  };
  if (config.sample) {
    // Without coverage, V8 replaces long-running loops with optimised code mid-call (OSR), and
    // the profiler, restarted every flush, then puts those samples on the caller. Plain
    // (non-OSR) optimisation still happens.
    try {
      setFlagsFromString('--no-use-osr');
    } catch {
      // older Node: the stacks are just less precise
    }
  }
  // Not inherited by the program's own child processes.
  delete process.env['TRACEWAVE_PORT'];
  delete process.env['TRACEWAVE_TOKEN'];
  const worker = new Worker(join(__dirname, 'worker.cjs'), {
    execArgv: [],
    workerData: config,
    stdout: false,
    stderr: false,
  });
  worker.unref();
  worker.on('error', (error) => {
    writeSync(2, `[tracewave] tracer stopped: ${error.message}\n`);
    Atomics.store(flag, 0, 1);
    Atomics.store(flag, 1, 1);
  });
  // The inspector keeps answering the worker while this thread waits.
  Atomics.wait(flag, 1, 0, START_WAIT_MS);
  process.on('exit', (code) => {
    if (Atomics.load(flag, 0) === 1) return;
    worker.postMessage({ final: true, code });
    Atomics.wait(flag, 0, 0, EXIT_WAIT_MS);
  });
}

if (isMainThread) {
  try {
    startTracer();
  } catch (error) {
    writeSync(
      2,
      `[tracewave] could not start tracing (${error instanceof Error ? error.message : String(error)}); running untraced\n`,
    );
  }
}
