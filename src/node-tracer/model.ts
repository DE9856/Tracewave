// Pure parts of the Node tracer: which scripts are project code, function identities, and turning
// V8 CPU profiles and precise coverage into the same messages the Python tracer sends
// (see python/tracewave_tracer/client.py). No inspector, no sockets: unit-tested in plain Node.

import { fileURLToPath } from 'node:url';

/** One function, announced once as {"k":"code"}; later messages refer to it by id. */
export interface CodeInfo {
  id: number;
  /** Absolute path. */
  file: string;
  name: string;
  /** 1-based line the function starts on. */
  line: number;
}

/** The parts of a V8 CPU profile used here (Profiler.stop). */
export interface CpuProfile {
  nodes: {
    id: number;
    callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number };
    children?: number[];
    positionTicks?: { line: number; ticks: number }[];
  }[];
  samples?: number[];
  /** Microseconds between consecutive samples (the first is from the profile's start). */
  timeDeltas?: number[];
  /** Microseconds on V8's monotonic clock. */
  startTime?: number;
  endTime?: number;
}

/** Most the samples are stretched to cover the time between two profiles. */
const MAX_STRETCH = 2;

/** The parts of precise coverage used here (Profiler.takePreciseCoverage). */
export interface ScriptCoverage {
  url: string;
  functions: { functionName: string; ranges: { startOffset: number; count: number }[] }[];
}

const SEP = /[\\/]/;

function normal(path: string, caseless: boolean): string {
  const p = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return caseless ? p.toLowerCase() : p;
}

/**
 * The file behind a script URL: `file:` URLs (CommonJS, ES modules) or a plain absolute path
 * (TypeScript run through Node's type stripping). Others (`node:` internals, eval) have none.
 */
export function scriptPath(url: string): string | undefined {
  if (url.startsWith('file:')) {
    try {
      return fileURLToPath(url);
    } catch {
      return undefined;
    }
  }
  return /^(?:[a-zA-Z]:[\\/]|\/)/.test(url) ? url : undefined;
}

/** Decides whether a script URL is project code: inside the root, outside node_modules. */
export class ProjectFilter {
  private readonly root: string;
  private readonly skip: string[];
  private readonly cache = new Map<string, string | null>();

  constructor(
    root: string,
    /** Folders never traced (the tracer itself). */
    skip: string[] = [],
    private readonly caseless = process.platform === 'win32',
  ) {
    this.root = normal(root, caseless);
    this.skip = skip.map((s) => normal(s, caseless));
  }

  /** The script's absolute path when it is project code, else undefined. */
  file(url: string): string | undefined {
    const cached = this.cache.get(url);
    if (cached !== undefined) return cached ?? undefined;
    const file = this.check(url);
    this.cache.set(url, file ?? null);
    return file;
  }

  private check(url: string): string | undefined {
    const path = scriptPath(url);
    if (path === undefined) return undefined;
    const p = normal(path, this.caseless);
    if (p !== this.root && !p.startsWith(`${this.root}/`)) return undefined;
    if (p.split('/').includes('node_modules')) return undefined;
    if (this.skip.some((s) => p === s || p.startsWith(`${s}/`))) return undefined;
    return path.split(SEP).join(process.platform === 'win32' ? '\\' : '/');
  }
}

/**
 * The name V8 reports, made explicit: a script's own top-level code (unnamed, at its very start)
 * is `<module>` like in Python, which maps to the file; other unnamed functions are `<anonymous>`.
 */
export function functionName(name: string, line0: number, column0: number): string {
  if (name) return name;
  return line0 === 0 && column0 === 0 ? '<module>' : '<anonymous>';
}

/** Function ids, keyed by file, start line and name (V8 names functions the same everywhere). */
export class CodeTable {
  private readonly byKey = new Map<string, CodeInfo>();
  private fresh: CodeInfo[] = [];

  id(file: string, line: number, name: string): number {
    const key = `${line}:${name}:${file}`;
    let code = this.byKey.get(key);
    if (!code) {
      code = { id: this.byKey.size + 1, file, name, line };
      this.byKey.set(key, code);
      this.fresh.push(code);
    }
    return code.id;
  }

  /** Functions seen since the last call, to announce before they are used. */
  takeNew(): CodeInfo[] {
    const fresh = this.fresh;
    this.fresh = [];
    return fresh;
  }
}

/** Start offsets of each line, for turning character offsets into 1-based lines. */
export function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

export function lineAt(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] ?? 0) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

export interface Sampled {
  /** Code ids, bottom first, of the project frames at the last sample. */
  stack: number[];
  /** The innermost project frame's id and its busiest line in this profile. */
  line?: [number, number];
}

/** The stack at the profile's last sample, keeping project frames only. */
export function lastStack(profile: CpuProfile, filter: ProjectFilter, codes: CodeTable): Sampled {
  const samples = profile.samples ?? [];
  const last = samples[samples.length - 1];
  if (last === undefined) return { stack: [] };
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map<number, number>();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const topFirst: number[] = [];
  let line: [number, number] | undefined;
  for (let id: number | undefined = last; id !== undefined; id = parent.get(id)) {
    const node = byId.get(id);
    if (!node) break;
    const file = filter.file(node.callFrame.url);
    if (file === undefined) continue;
    const { lineNumber, columnNumber } = node.callFrame;
    const name = functionName(node.callFrame.functionName, lineNumber, columnNumber);
    const cid = codes.id(file, lineNumber + 1, name);
    if (topFirst[topFirst.length - 1] === cid) continue; // recursion within one line
    if (line === undefined) {
      const ticks = node.positionTicks ?? [];
      const busiest = ticks.reduce<{ line: number; ticks: number } | undefined>(
        (best, t) => (best === undefined || t.ticks > best.ticks ? t : best),
        undefined,
      );
      line = [cid, busiest?.line ?? node.callFrame.lineNumber + 1];
    }
    topFirst.push(cid);
  }
  const result: Sampled = { stack: topFirst.reverse() };
  if (line) result.line = line;
  return result;
}

/**
 * Seconds per function in a profile, from its samples: each sample's interval counts as own time
 * of the innermost project function on its stack (including time in library code it called)
 * and as total time of every project function on the stack (once, even when recursive).
 * Samples with no project code (idle, GC, Node internals) count for nothing.
 * Restarting the profiler leaves a gap without samples (10-20 ms, several times a second):
 * with `previousEnd`, the end of the profile before this one, the samples stand for the time
 * since then, or every function would look faster than it is.
 */
export function profileTimes(
  profile: CpuProfile,
  filter: ProjectFilter,
  codes: CodeTable,
  previousEnd?: number,
): Map<number, { total: number; own: number }> {
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  const times = new Map<number, { total: number; own: number }>();
  if (samples.length === 0) return times;
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map<number, number>();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  // Project frames per profile node, top first, computed once per node.
  const frames = new Map<number, number[]>();
  const framesOf = (leaf: number): number[] => {
    const known = frames.get(leaf);
    if (known) return known;
    const list: number[] = [];
    for (let id: number | undefined = leaf; id !== undefined; id = parent.get(id)) {
      const node = byId.get(id);
      if (!node) break;
      const file = filter.file(node.callFrame.url);
      if (file === undefined) continue;
      const { lineNumber, columnNumber } = node.callFrame;
      const cid = codes.id(
        file,
        lineNumber + 1,
        functionName(node.callFrame.functionName, lineNumber, columnNumber),
      );
      if (!list.includes(cid)) list.push(cid);
    }
    frames.set(leaf, list);
    return list;
  };
  // A sample lasts until the next one; the last one, as long as the average interval.
  const known = deltas.slice(1);
  const average = known.length > 0 ? known.reduce((s, d) => s + d, 0) / known.length : 0;
  const sampled = average * samples.length;
  const covered =
    previousEnd !== undefined && profile.endTime !== undefined ? profile.endTime - previousEnd : 0;
  const stretch = sampled > 0 ? Math.min(MAX_STRETCH, Math.max(1, covered / sampled)) : 1;
  for (let i = 0; i < samples.length; i++) {
    const list = framesOf(samples[i] as number);
    if (list.length === 0) continue;
    const seconds = (Math.max(0, deltas[i + 1] ?? average) * stretch) / 1e6;
    list.forEach((cid, depth) => {
      const entry = times.get(cid) ?? { total: 0, own: 0 };
      entry.total += seconds;
      if (depth === 0) entry.own += seconds;
      times.set(cid, entry);
    });
  }
  return times;
}

/**
 * Calls per function since the last coverage take (V8 resets the counters on each take).
 * `source` returns a script's text, for turning offsets into lines.
 */
/**
 * Calls seen in a profile, for stacks-only mode: a project function counts once each time it
 * appears in a sample's stack of project functions where the previous sample's stack differed
 * below it. Samples with no project function (garbage collection, idle, native code) are
 * skipped, and frames only count as returned once a shorter stack holds for RETURN_SAMPLES
 * samples (V8 sometimes can't walk the whole stack and reports only the caller). Counts are
 * estimates: back-to-back calls between samples look like one, and a longer gap in V8's stacks
 * can look like a second call. `previous` is the last stack of the previous profile (keys,
 * bottom first), returned as `last`.
 */
export const RETURN_SAMPLES = 10;

export function sampledCalls(
  profile: CpuProfile,
  filter: ProjectFilter,
  codes: CodeTable,
  previous: readonly string[],
): { counts: Map<number, number>; last: string[] } {
  const counts = new Map<number, number>();
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map<number, number>();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  // Per profile node: its project frames, bottom first, as [key, code id]. Each profile has its
  // own node ids, so stacks are compared by key (a frame's place in the path and its function).
  const known = new Map<number, [string, number][]>();
  const stackOf = (leaf: number): [string, number][] => {
    const cached = known.get(leaf);
    if (cached) return cached;
    const list: [string, number][] = [];
    const node = byId.get(leaf);
    const up = parent.get(leaf);
    if (up !== undefined) list.push(...stackOf(up));
    const f = node?.callFrame;
    const file = f ? filter.file(f.url) : undefined;
    if (f && file !== undefined) {
      const name = functionName(f.functionName, f.lineNumber, f.columnNumber);
      const cid = codes.id(file, f.lineNumber + 1, name);
      list.push([`${list.length > 0 ? list[list.length - 1]?.[0] : ''}>${cid}`, cid]);
    }
    known.set(leaf, list);
    return list;
  };
  let before: readonly string[] = previous;
  let shorter = 0;
  for (const leaf of profile.samples ?? []) {
    const stack = stackOf(leaf);
    if (stack.length === 0) continue;
    if (stack.length < before.length && stack.every(([key], i) => key === before[i])) {
      // Only frames on top are missing: a return, or a sample that lost them.
      if (++shorter >= RETURN_SAMPLES) {
        before = stack.map(([key]) => key);
        shorter = 0;
      }
      continue;
    }
    shorter = 0;
    let same = 0;
    while (same < before.length && same < stack.length && before[same] === stack[same]?.[0]) {
      same++;
    }
    for (const [, cid] of stack.slice(same)) counts.set(cid, (counts.get(cid) ?? 0) + 1);
    before = stack.map(([key]) => key);
  }
  return { counts, last: [...before] };
}

export function coverageCounts(
  scripts: readonly ScriptCoverage[],
  filter: ProjectFilter,
  codes: CodeTable,
  starts: (file: string) => readonly number[] | undefined,
): Map<number, number> {
  const counts = new Map<number, number>();
  for (const script of scripts) {
    const file = filter.file(script.url);
    if (file === undefined) continue;
    const lines = starts(file);
    if (!lines) continue;
    for (const fn of script.functions) {
      const range = fn.ranges[0];
      if (!range || range.count <= 0) continue;
      const line = lineAt(lines, range.startOffset);
      const column = range.startOffset - (lines[line - 1] ?? 0);
      const name = functionName(fn.functionName, line - 1, column);
      const cid = codes.id(file, line, name);
      counts.set(cid, (counts.get(cid) ?? 0) + range.count);
    }
  }
  return counts;
}

/** The inspector's view of a thrown value (Runtime.RemoteObject, the fields used here). */
export interface ThrownValue {
  type?: string;
  subtype?: string;
  className?: string;
  description?: string;
  value?: unknown;
}

const MAX_MESSAGE = 300;

function cap(text: string): string {
  const line = text.trim().split(/\r?\n/, 1)[0] ?? '';
  return line.length > MAX_MESSAGE ? `${line.slice(0, MAX_MESSAGE - 1)}…` : line;
}

/**
 * Type name and first line of the message of a thrown value: `TypeError` and "Cannot read…" for
 * errors (whose description is their stack), `string` and the text for `throw 'oops'`.
 */
export function describeThrown(thrown: ThrownValue | undefined): [string, string] {
  if (!thrown) return ['Error', ''];
  if (thrown.type === 'object' && thrown.subtype === 'error') {
    const kind = thrown.className || 'Error';
    const first = cap(thrown.description ?? '');
    // "TypeError: message" (or a subclass's own name first): drop the leading name.
    const colon = first.indexOf(': ');
    const message =
      colon >= 0 && !/\s/.test(first.slice(0, colon)) ? first.slice(colon + 2) : first;
    return [kind, message === kind ? '' : message];
  }
  if (thrown.type === 'object')
    return [thrown.className || 'Object', cap(thrown.description ?? '')];
  const text = thrown.value !== undefined ? String(thrown.value) : (thrown.description ?? '');
  return [thrown.type ?? 'value', cap(text)];
}
