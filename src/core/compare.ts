// Compares two recorded runs function by function ("Compare Recordings…"): what ran only in one
// of them, what started or stopped failing, and what got slower or faster. Pure.

import type { Graph, MapEdge, MapNode, NodeId } from '../shared/model';
import type { CompareChange, ChangeKind } from '../shared/protocol';
import type { Recording } from './recording';

/** Per-function totals of one run. */
export interface RunSummary {
  /** Functions that ran (entered, or seen on a stack). */
  ran: Set<NodeId>;
  calls: Map<NodeId, number>;
  errors: Map<NodeId, number>;
  own: Map<NodeId, number>;
  /** Whether the run has timings at all (live runs of this version). */
  timed: boolean;
}

export function summarize(recording: Recording): RunSummary {
  const s: RunSummary = {
    ran: new Set(),
    calls: new Map(),
    errors: new Map(),
    own: new Map(),
    timed: false,
  };
  for (const frame of recording.frames) {
    for (const stack of frame.stacks) for (const node of stack.frames) s.ran.add(node);
    for (const { node, count } of frame.touched) {
      s.ran.add(node);
      s.calls.set(node, (s.calls.get(node) ?? 0) + count);
    }
    for (const { node, count } of frame.errors ?? []) {
      s.errors.set(node, (s.errors.get(node) ?? 0) + count);
    }
    for (const { node, own } of frame.time ?? []) {
      s.timed = true;
      s.own.set(node, (s.own.get(node) ?? 0) + own);
    }
  }
  return s;
}

/** A change counts as more or less only past this ratio (and these minimums, against noise). */
export const CHANGE_RATIO = 1.25;
const MIN_SECONDS = 0.002;
const MIN_CALLS = 2;

/**
 * How each function changed from `before` to `after`, most notable first: failures, then new
 * and gone functions, then the biggest slowdowns and speedups. Unchanged functions are left out.
 * Speed compares own time when both runs are timed, else call counts. With both runs' maps,
 * a function that was renamed or moved to another file is matched up (see pairRenamed) and
 * reported once, under its new id, with `was` set.
 */
export function compareRuns(
  before: RunSummary,
  after: RunSummary,
  graphs?: { before: Graph; after: Graph },
): CompareChange[] {
  const byTime = before.timed && after.timed;
  const changes: CompareChange[] = [];
  const pairs = graphs ? pairRenamed(before, after, graphs.before, graphs.after) : new Map();
  const paired = new Set(pairs.values());
  for (const [now, was] of pairs) {
    const change: CompareChange = {
      node: now,
      was,
      kind: 'same',
      calls: [before.calls.get(was) ?? 0, after.calls.get(now) ?? 0],
      errors: [before.errors.get(was) ?? 0, after.errors.get(now) ?? 0],
      own: [before.own.get(was) ?? 0, after.own.get(now) ?? 0],
    };
    const kind = kindOf(change, true, true, byTime);
    change.kind = kind === 'same' ? 'renamed' : kind;
    changes.push(change);
  }
  for (const node of new Set([...before.ran, ...after.ran])) {
    if (pairs.has(node) || paired.has(node)) continue;
    const change: CompareChange = {
      node,
      kind: 'same',
      calls: [before.calls.get(node) ?? 0, after.calls.get(node) ?? 0],
      errors: [before.errors.get(node) ?? 0, after.errors.get(node) ?? 0],
      own: [before.own.get(node) ?? 0, after.own.get(node) ?? 0],
    };
    change.kind = kindOf(change, before.ran.has(node), after.ran.has(node), byTime);
    if (change.kind !== 'same') changes.push(change);
  }
  const order: Record<ChangeKind, number> = {
    failed: 0,
    new: 1,
    gone: 2,
    slower: 3,
    faster: 4,
    fixed: 5,
    renamed: 6,
    same: 7,
  };
  const size = (c: CompareChange): number => {
    const [a, b] = byTime ? c.own : c.calls;
    return Math.abs(Math.log((b + 1e-9) / (a + 1e-9)));
  };
  return changes.sort((x, y) => order[x.kind] - order[y.kind] || size(y) - size(x));
}

function kindOf(
  c: CompareChange,
  inBefore: boolean,
  inAfter: boolean,
  byTime: boolean,
): ChangeKind {
  if (c.errors[1] > 0 && c.errors[0] === 0) return 'failed';
  if (!inBefore) return 'new';
  if (!inAfter) return 'gone';
  if (c.errors[0] > 0 && c.errors[1] === 0) return 'fixed';
  const [a, b] = byTime ? c.own : c.calls;
  const floor = byTime ? MIN_SECONDS : MIN_CALLS;
  if (Math.max(a, b) < floor) return 'same';
  if (b >= Math.max(a, floor) * CHANGE_RATIO) return 'slower';
  if (a >= Math.max(b, floor) * CHANGE_RATIO) return 'faster';
  return 'same';
}

/**
 * Functions renamed or moved between two runs: later id → earlier id. Only functions that ran
 * in their run and whose id the other run's map doesn't have are candidates, and each is paired
 * at most once, best match first:
 * - moved: the same name in another file, when that name is unique on both sides;
 * - renamed: in the same file, a similar name (at least half the characters in place), or a
 *   body of the same length starting within RENAME_LINES lines.
 */
export function pairRenamed(
  before: RunSummary,
  after: RunSummary,
  beforeGraph: Graph,
  afterGraph: Graph,
): Map<NodeId, NodeId> {
  const inBefore = new Map(beforeGraph.nodes.map((n) => [n.id, n]));
  const inAfter = new Map(afterGraph.nodes.map((n) => [n.id, n]));
  const isFunction = (n: MapNode | undefined): n is MapNode =>
    n !== undefined && n.kind === 'function' && n.external !== true;
  const gone = [...before.ran]
    .filter((id) => !inAfter.has(id))
    .map((id) => inBefore.get(id))
    .filter(isFunction);
  const added = [...after.ran]
    .filter((id) => !inBefore.has(id))
    .map((id) => inAfter.get(id))
    .filter(isFunction);
  const pairs = new Map<NodeId, NodeId>();
  const used = new Set<NodeId>();
  // Moved: one function of that name went, one came, in another file.
  const byName = (list: MapNode[]) => {
    const names = new Map<string, MapNode[]>();
    for (const n of list) names.set(n.name, [...(names.get(n.name) ?? []), n]);
    return names;
  };
  const goneNames = byName(gone);
  for (const [name, list] of byName(added)) {
    const old = goneNames.get(name);
    const now = list[0];
    if (list.length === 1 && old?.length === 1 && old[0] && now && old[0].file !== now.file) {
      pairs.set(now.id, old[0].id);
      used.add(old[0].id);
    }
  }
  // Renamed in the same file: score every candidate pair, take the best ones first.
  const scored: { now: NodeId; was: NodeId; score: number }[] = [];
  for (const now of added) {
    if (pairs.has(now.id)) continue;
    for (const old of gone) {
      if (used.has(old.id) || old.file !== now.file) continue;
      const names = similarity(old.name, now.name);
      const sameShape =
        old.range !== undefined &&
        now.range !== undefined &&
        old.range[1] - old.range[0] === now.range[1] - now.range[0] &&
        Math.abs(old.range[0] - now.range[0]) <= RENAME_LINES;
      if (names >= 0.5 || sameShape) {
        scored.push({ now: now.id, was: old.id, score: names + (sameShape ? 1 : 0) });
      }
    }
  }
  scored.sort((a, b) => b.score - a.score);
  for (const { now, was, score } of scored) {
    if (pairs.has(now) || used.has(was) || score <= 0) continue;
    pairs.set(now, was);
    used.add(was);
  }
  return pairs;
}

export const RENAME_LINES = 3;

/** 1 for equal strings, 0 for nothing in common: 1 − edit distance / longer length. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const longer = Math.max(a.length, b.length);
  if (longer === 0) return 1;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      next[j] = Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + cost);
    }
    row = next;
  }
  return 1 - (row[b.length] ?? longer) / longer;
}

/**
 * `after`'s map, plus what only `before` had (so functions that stopped running still show),
 * except `skip`: earlier ids of functions that were renamed or moved.
 */
export function mergeGraphs(
  before: Graph,
  after: Graph,
  skip: ReadonlySet<NodeId> = new Set(),
): Graph {
  const nodes = new Map<NodeId, MapNode>(after.nodes.map((n) => [n.id, n]));
  for (const n of before.nodes) {
    if (nodes.has(n.id) || skip.has(n.id)) continue;
    // A function whose file only `before` had needs that file too.
    if (n.parent !== undefined && !nodes.has(n.parent)) {
      const parent = before.nodes.find((p) => p.id === n.parent);
      if (parent) nodes.set(parent.id, parent);
    }
    nodes.set(n.id, n);
  }
  const edges = new Map<string, MapEdge>(after.edges.map((e) => [e.id, e]));
  for (const e of before.edges) {
    if (!edges.has(e.id) && nodes.has(e.from) && nodes.has(e.to)) edges.set(e.id, e);
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}
