// The Node tracer's worker thread. It profiles the main thread through the inspector (which keeps
// answering while the main thread is busy or blocked), and streams what it sees to the extension
// in the Python tracer's NDJSON format: a CPU profile gives the current stack, precise coverage
// gives exact call counts, and pausing on exceptions (then resuming at once) finds functions that
// threw. It must never break the user's program: on any failure it warns once and goes quiet.

import { readFileSync, writeSync } from 'node:fs';
import { Session } from 'node:inspector';
import { connect, type Socket } from 'node:net';
import { parentPort, workerData } from 'node:worker_threads';
import {
  CodeTable,
  coverageCounts,
  describeThrown,
  functionName,
  scriptPath,
  lastStack,
  lineStarts,
  profileTimes,
  ProjectFilter,
  sampledCalls,
  type CpuProfile,
  type ScriptCoverage,
  type ThrownValue,
} from './model';

export interface TracerConfig {
  port: number;
  token: string;
  root: string;
  /** Folders never traced (the tracer's own). */
  skip: string[];
  /** Stacks only: no precise coverage (which keeps V8 from optimising); calls are estimated. */
  sample: boolean;
  /** [0]: set when the final flush is done; [1]: set when tracing started (or gave up). */
  flag: Int32Array;
}

const FLUSH_MS = 100;
const THREAD = 1;

const config = workerData as TracerConfig;
const filter = new ProjectFilter(config.root, config.skip);
const codes = new CodeTable();
const starts = new Map<string, readonly number[] | null>();
const errors = new Map<number, number>();
/** The last exception per function since the last batch: type name, message. */
const exceptions = new Map<number, [string, string]>();
/** Script URLs by id: paused call frames carry only the id. */
const scripts = new Map<string, string>();
const t0 = performance.now();
let socket: Socket | undefined;
let failed = false;
let lastState = '';
/** Sampling: the last sample's path (call-frame keys, bottom first), to tell new calls. */
let previousPath: string[] = [];
/** When the last profile ended (V8's clock), to count the time the profiler needs to restart. */
let previousEnd: number | undefined;
let busy: Promise<void> = Promise.resolve();
// The worker's own event loop must stay alive while it waits on inspector replies.
const keepAlive = setInterval(() => undefined, 1 << 30);

const session = new Session();

function warn(message: string): void {
  try {
    writeSync(2, `[tracewave] ${message}\n`);
  } catch {
    // nowhere to report
  }
}

function signal(index: 0 | 1): void {
  Atomics.store(config.flag, index, 1);
  Atomics.notify(config.flag, index);
}

function post<T>(method: string, params: object = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    session.post(method, params, (error, result) => {
      if (error) reject(error);
      else resolve(result as T);
    });
  });
}

function send(messages: object[]): Promise<void> {
  if (!socket || failed || messages.length === 0) return Promise.resolve();
  const text = messages.map((m) => JSON.stringify(m)).join('\n') + '\n';
  return new Promise((resolve) => socket?.write(text, () => resolve()));
}

function fail(message: string): void {
  if (failed) return;
  failed = true;
  warn(message);
  clearInterval(keepAlive);
  socket?.destroy();
  signal(1);
  signal(0);
}

function sourceLines(file: string): readonly number[] | undefined {
  let lines = starts.get(file);
  if (lines === undefined) {
    try {
      lines = lineStarts(readFileSync(file, 'utf8'));
    } catch {
      lines = null;
    }
    starts.set(file, lines);
  }
  return lines ?? undefined;
}

interface PausedFrame {
  functionName: string;
  functionLocation?: { scriptId: string; lineNumber: number; columnNumber: number };
  location: { scriptId: string; lineNumber: number; columnNumber: number };
}

function onPaused(params: { reason: string; callFrames: PausedFrame[]; data?: ThrownValue }): void {
  try {
    if (params.reason === 'exception' || params.reason === 'promiseRejection') {
      // The innermost project function the exception came from.
      for (const frame of params.callFrames) {
        const where = frame.functionLocation ?? frame.location;
        const file = filter.file(scripts.get(where.scriptId) ?? '');
        if (file === undefined) continue;
        const name = functionName(frame.functionName, where.lineNumber, where.columnNumber);
        const cid = codes.id(file, where.lineNumber + 1, name);
        errors.set(cid, (errors.get(cid) ?? 0) + 1);
        exceptions.set(cid, describeThrown(params.data));
        break;
      }
    }
  } finally {
    // Any pause (exceptions, `debugger;` statements) resumes at once.
    void post('Debugger.resume').catch(() => undefined);
  }
}

async function start(): Promise<void> {
  socket = await new Promise<Socket>((resolve, reject) => {
    const s = connect(config.port, '127.0.0.1');
    s.setNoDelay(true);
    s.once('connect', () => resolve(s));
    s.once('error', reject);
    s.setTimeout(3000, () => reject(new Error('timed out')));
  });
  socket.setTimeout(0);
  socket.on('error', (error) =>
    fail(`connection to VS Code lost (${error.message}); tracing stopped`),
  );
  session.connectToMainThread();
  await post('Profiler.enable');
  await post('Profiler.setSamplingInterval', { interval: 1000 });
  if (!config.sample) {
    await post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
  }
  await post('Profiler.start');
  session.on('Debugger.paused', (message) => onPaused(message.params as never));
  session.on('Debugger.scriptParsed', (message) => {
    const { scriptId, url } = message.params as { scriptId: string; url: string };
    if (scriptPath(url) !== undefined) scripts.set(scriptId, url);
  });
  await post('Debugger.enable');
  await post('Debugger.setBlackboxPatterns', {
    patterns: ['^node:', '/node_modules/', '^internal/'],
  });
  await post('Debugger.setPauseOnExceptions', { state: 'all' });
  await send([
    {
      k: 'hello',
      v: 1,
      token: config.token,
      py: process.version,
      impl: config.sample ? 'node sampling' : 'node',
      pid: process.pid,
    },
    { k: 'thread', id: THREAD, name: 'MainThread' },
  ]);
}

async function cycle(final: boolean, exitCode = 0): Promise<void> {
  if (failed) return;
  const { profile } = await post<{ profile: CpuProfile }>('Profiler.stop');
  if (!final) await post('Profiler.start');
  const sampled = final ? { stack: [] } : lastStack(profile, filter, codes);
  let counts: Map<number, number>;
  if (config.sample) {
    const seen = sampledCalls(profile, filter, codes, previousPath);
    counts = seen.counts;
    previousPath = seen.last;
  } else {
    const { result } = await post<{ result: ScriptCoverage[] }>('Profiler.takePreciseCoverage');
    counts = coverageCounts(result, filter, codes, sourceLines);
  }
  const times = profileTimes(profile, filter, codes, previousEnd);
  previousEnd = profile.endTime;
  const fresh = codes.takeNew().map((c) => ({ k: 'code', ...c }));
  const state = JSON.stringify(sampled);
  const messages: object[] = fresh;
  if (counts.size > 0 || errors.size > 0 || times.size > 0 || state !== lastState || final) {
    lastState = state;
    const countMap = Object.fromEntries(counts);
    messages.push({
      k: 'batch',
      t: Math.round(performance.now() - t0) / 1000,
      ev: [],
      dropped: 0,
      stacks: sampled.stack.length > 0 ? { [THREAD]: sampled.stack } : {},
      lines: 'line' in sampled && sampled.line ? { [THREAD]: sampled.line } : {},
      counts: countMap,
      errors: Object.fromEntries(errors),
      exc: Object.fromEntries(exceptions),
      time: Object.fromEntries(
        [...times].map(([cid, t]) => [cid, [round6(t.total), round6(t.own)]]),
      ),
      tcounts: counts.size > 0 ? { [THREAD]: countMap } : {},
    });
    errors.clear();
    exceptions.clear();
  }
  if (final) messages.push({ k: 'bye', exit: exitCode });
  await send(messages);
}

function schedule(final: boolean, exitCode?: number): Promise<void> {
  busy = busy
    .then(() => cycle(final, exitCode))
    .catch((error: unknown) => {
      fail(`tracing stopped: ${error instanceof Error ? error.message : String(error)}`);
    });
  return busy;
}

start()
  .then(() => {
    signal(1);
    const timer = setInterval(() => void schedule(false), FLUSH_MS);
    parentPort?.on('message', (message: { final?: boolean; code?: number }) => {
      if (!message.final) return;
      clearInterval(timer);
      void schedule(true, message.code ?? 0).then(() => {
        // A connected session makes Node print "Waiting for the debugger to disconnect...".
        try {
          session.disconnect();
        } catch {
          // already gone
        }
        socket?.end(() => signal(0));
        // If the socket can't finish, don't hold the program up for long.
        setTimeout(() => signal(0), 500);
      });
    });
  })
  .catch((error: unknown) => {
    fail(
      `could not start tracing (${error instanceof Error ? error.message : String(error)}); running untraced`,
    );
  });

function round6(seconds: number): number {
  return Math.round(seconds * 1e6) / 1e6;
}
