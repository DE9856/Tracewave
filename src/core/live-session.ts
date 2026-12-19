// One live run's state, built from the tracer's messages (see python/tracewave_tracer/client.py):
// announced code objects, thread names, and per batch the stacks, counts and running line.
// Code objects resolve to map nodes through a callback, cached per code id.

import type { NodeId } from '../shared/model';
import type { ThreadStack } from '../shared/protocol';

export const TRACER_PROTOCOL_VERSION = 1;

export interface TracerHello {
  k: 'hello';
  v: number;
  token: string;
  py: string;
  impl: string;
  pid: number;
}

export interface TracerCode {
  id: number;
  /** Absolute path as the tracer saw it. */
  file: string;
  name: string;
  /** 1-based first line. */
  line: number;
}

export interface LiveUpdate {
  stacks: ThreadStack[];
  /** Nodes entered since the previous batch, with how often. */
  touched: { node: NodeId; count: number }[];
  /** The running line of the first thread: absolute file and 0-based line. */
  line?: { file: string; line: number };
}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value);

export function isTracerHello(value: unknown): value is TracerHello {
  return (
    isRecord(value) &&
    value['k'] === 'hello' &&
    isInt(value['v']) &&
    typeof value['token'] === 'string' &&
    typeof value['py'] === 'string' &&
    typeof value['impl'] === 'string' &&
    isInt(value['pid'])
  );
}

export class LiveSession {
  private readonly codes = new Map<number, TracerCode>();
  private readonly resolved = new Map<number, NodeId | null>();
  private readonly threadNames = new Map<number, string>();
  private readonly threadIds = new Map<number, number>();
  private exit: number | undefined;
  private finished = false;
  hello: TracerHello | undefined;

  constructor(private readonly resolve: (code: TracerCode) => NodeId | undefined) {}

  /** The program's exit code, once the tracer said goodbye. */
  get exitCode(): number | undefined {
    return this.exit;
  }

  get done(): boolean {
    return this.finished;
  }

  /** Forget resolved nodes (call when the map changed). */
  invalidate(): void {
    this.resolved.clear();
  }

  /** Applies one tracer message; returns what to show when it was a batch. */
  handle(message: unknown): LiveUpdate | undefined {
    if (!isRecord(message)) return undefined;
    switch (message['k']) {
      case 'hello':
        if (isTracerHello(message)) this.hello = message;
        return undefined;
      case 'code': {
        const { id, file, name, line } = message;
        if (isInt(id) && typeof file === 'string' && typeof name === 'string' && isInt(line)) {
          this.codes.set(id, { id, file, name, line });
          this.resolved.delete(id);
        }
        return undefined;
      }
      case 'thread':
        if (isInt(message['id']) && typeof message['name'] === 'string') {
          this.threadNames.set(message['id'], message['name']);
        }
        return undefined;
      case 'batch':
        return this.batch(message);
      case 'bye':
        this.finished = true;
        if (isInt(message['exit'])) this.exit = message['exit'];
        return { stacks: [], touched: [] };
      default:
        return undefined;
    }
  }

  private batch(message: Json): LiveUpdate {
    const rawStacks = isRecord(message['stacks']) ? message['stacks'] : {};
    const threads = Object.keys(rawStacks)
      .map(Number)
      .filter((t) => Number.isFinite(t))
      // The main thread first: its running line is the one highlighted in the editor.
      .sort((a, b) => this.rank(a) - this.rank(b));

    const stacks: ThreadStack[] = [];
    for (const thread of threads) {
      const raw = rawStacks[String(thread)];
      if (!Array.isArray(raw)) continue;
      const frames: NodeId[] = [];
      // The tracer sends bottom first; the map wants top first.
      for (let i = raw.length - 1; i >= 0; i--) {
        const cid: unknown = raw[i];
        const node = isInt(cid) ? this.node(cid) : undefined;
        if (node !== undefined && node !== frames[frames.length - 1]) frames.push(node);
      }
      if (frames.length === 0) continue;
      const name = this.threadNames.get(thread);
      stacks.push(
        name === undefined
          ? { thread: this.threadId(thread), frames }
          : { thread: this.threadId(thread), name, frames },
      );
    }

    const counts = isRecord(message['counts']) ? message['counts'] : {};
    const touched = new Map<NodeId, number>();
    for (const [cid, count] of Object.entries(counts)) {
      const node = this.node(Number(cid));
      if (node !== undefined && isInt(count)) touched.set(node, (touched.get(node) ?? 0) + count);
    }

    const update: LiveUpdate = {
      stacks,
      touched: [...touched].map(([node, count]) => ({ node, count })),
    };
    const lines = isRecord(message['lines']) ? message['lines'] : {};
    for (const thread of threads) {
      const entry = lines[String(thread)];
      if (!Array.isArray(entry) || !isInt(entry[0]) || !isInt(entry[1])) continue;
      const code = this.codes.get(entry[0]);
      if (code) {
        update.line = { file: code.file, line: Math.max(0, entry[1] - 1) };
        break;
      }
    }
    return update;
  }

  private node(cid: number): NodeId | undefined {
    const cached = this.resolved.get(cid);
    if (cached !== undefined) return cached ?? undefined;
    const code = this.codes.get(cid);
    if (!code) return undefined;
    const node = this.resolve(code);
    this.resolved.set(cid, node ?? null);
    return node;
  }

  private rank(thread: number): number {
    return this.threadNames.get(thread) === 'MainThread' ? 0 : 1;
  }

  /** Small, stable numbers for the tracer's thread idents. */
  private threadId(ident: number): number {
    let id = this.threadIds.get(ident);
    if (id === undefined) {
      id = this.threadIds.size + 1;
      this.threadIds.set(ident, id);
    }
    return id;
  }
}
