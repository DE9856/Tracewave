// What the static mapper records per file, and how those records become the graph. Pure: the
// extension gathers records from language servers; this file never talks to VS Code.

import { edgeId, type Graph, type MapEdge, type MapNode, type NodeId } from '../shared/model';
import { Resolver } from './resolver';

export interface FunctionRecord {
  /** Dotted name including containers, e.g. `Server.handle`. */
  qualname: string;
  /** 0-based first and last line. */
  range: [number, number];
}

export interface CallRecord {
  /** Qualname of the calling function in this file. */
  from: string;
  /** Workspace-relative path of the callee's file. */
  toPath: string;
  /** 0-based line of the callee's name. */
  toLine: number;
  /** The callee's name as the language server reports it (used for constructor calls). */
  toName: string;
  /** Number of call sites. */
  count: number;
}

export interface FileRecord {
  path: string;
  functions: FunctionRecord[];
  calls: CallRecord[];
}

const CONSTRUCTOR_NAMES = ['__init__', 'constructor', 'new', 'init'];

/**
 * Builds the graph: one file node per file that has functions, one node per function and one
 * edge per resolved call. Calls to classes resolve to their constructor when there is one.
 * Self-calls and calls that can't be resolved to a mapped function are dropped.
 */
export function buildGraph(records: Iterable<FileRecord>): Graph {
  const nodes: MapNode[] = [];
  const idOf = new Map<string, NodeId>(); // `${path}\0${qualname}` → node id
  const sorted = [...records].sort((a, b) => a.path.localeCompare(b.path));

  for (const record of sorted) {
    if (record.functions.length === 0) continue;
    nodes.push({ id: record.path, kind: 'file', file: record.path, name: record.path });
    const used = new Set<string>();
    for (const fn of record.functions) {
      // Duplicate names (overloads, redefinitions) get their line appended to stay unique.
      let id = `${record.path}::${fn.qualname}`;
      if (used.has(id)) id = `${id}@${fn.range[0] + 1}`;
      used.add(id);
      if (!idOf.has(`${record.path}\0${fn.qualname}`))
        idOf.set(`${record.path}\0${fn.qualname}`, id);
      nodes.push({
        id,
        kind: 'function',
        file: record.path,
        range: fn.range,
        parent: record.path,
        name: fn.qualname,
      });
    }
  }

  const resolver = new Resolver(nodes);
  const byName = new Map<string, MapNode[]>(); // `${path}\0${last name part}` → functions
  for (const node of nodes) {
    if (node.kind !== 'function') continue;
    const key = `${node.file}\0${node.name.slice(node.name.lastIndexOf('.') + 1)}`;
    const list = byName.get(key);
    if (list) list.push(node);
    else byName.set(key, [node]);
  }
  // By name first: the caller's record keeps the callee's line from when the caller was mapped,
  // and the callee's file may have changed since. The line only breaks ties between same names.
  const resolve = (call: CallRecord): NodeId | undefined => {
    const short = call.toName.slice(call.toName.lastIndexOf('.') + 1);
    const named = byName.get(`${call.toPath}\0${short}`) ?? [];
    if (named.length === 1) return named[0]?.id;
    const atLine = resolver.functionAt(call.toPath, call.toLine);
    if (named.length > 1) {
      return named.find((n) => n.id === atLine)?.id ?? closest(named, call.toLine);
    }
    return atLine ?? constructorOf(idOf, call.toPath, call.toName);
  };
  const edges = new Map<string, MapEdge>();
  for (const record of sorted) {
    for (const call of record.calls) {
      const from = idOf.get(`${record.path}\0${call.from}`);
      if (from === undefined) continue;
      const to = resolve(call);
      if (to === undefined || to === from) continue;
      const id = edgeId(from, to);
      const existing = edges.get(id);
      if (existing) existing.weight = (existing.weight ?? 1) + call.count;
      else edges.set(id, { id, from, to, origin: 'static', weight: call.count });
    }
  }
  return { nodes, edges: [...edges.values()] };
}

function closest(nodes: readonly MapNode[], line: number): NodeId | undefined {
  let best: MapNode | undefined;
  for (const node of nodes) {
    const distance = Math.abs((node.range?.[0] ?? 0) - line);
    if (!best || distance < Math.abs((best.range?.[0] ?? 0) - line)) best = node;
  }
  return best?.id;
}

function constructorOf(
  idOf: ReadonlyMap<string, NodeId>,
  path: string,
  className: string,
): NodeId | undefined {
  for (const name of CONSTRUCTOR_NAMES) {
    const id = idOf.get(`${path}\0${className}.${name}`);
    if (id !== undefined) return id;
  }
  return undefined;
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Validates the built-in Python mapper's output (python/tracewave_tracer/static_map.py) and
 * returns its records; malformed entries are dropped.
 */
export function parseStaticMapOutput(value: unknown): { records: FileRecord[]; errors: string[] } {
  const records: FileRecord[] = [];
  const errors: string[] = [];
  if (!isRecord(value)) return { records, errors: ['not an object'] };
  for (const e of Array.isArray(value['errors']) ? value['errors'] : []) {
    if (isRecord(e) && typeof e['path'] === 'string')
      errors.push(`${e['path']}: ${String(e['error'])}`);
  }
  for (const f of Array.isArray(value['files']) ? value['files'] : []) {
    if (!isRecord(f) || typeof f['path'] !== 'string') continue;
    const functions: FunctionRecord[] = [];
    for (const fn of Array.isArray(f['functions']) ? f['functions'] : []) {
      if (!isRecord(fn) || typeof fn['qualname'] !== 'string') continue;
      const range = fn['range'];
      if (!Array.isArray(range) || !isInt(range[0]) || !isInt(range[1])) continue;
      functions.push({ qualname: fn['qualname'], range: [range[0], range[1]] });
    }
    const calls: CallRecord[] = [];
    for (const c of Array.isArray(f['calls']) ? f['calls'] : []) {
      if (
        isRecord(c) &&
        typeof c['from'] === 'string' &&
        typeof c['toPath'] === 'string' &&
        isInt(c['toLine']) &&
        typeof c['toName'] === 'string' &&
        isInt(c['count'])
      ) {
        calls.push({
          from: c['from'],
          toPath: c['toPath'],
          toLine: c['toLine'],
          toName: c['toName'],
          count: c['count'],
        });
      }
    }
    records.push({ path: f['path'], functions, calls });
  }
  return { records, errors };
}
