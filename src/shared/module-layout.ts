// Lays the visible map out as a circuit board: each expanded file is a "module" with its
// functions stacked inside as chips; modules are placed left to right by dagre following the
// calls between them. Files with no calls to or from others are packed in a grid underneath, so
// a big project doesn't become one tall column. Pure (no DOM): the caller measures text.
//
// Calls between modules are routed like circuit traces: out of the caller's chip sideways, down
// a lane in the empty gap between dagre's rank columns, across any column in between at the
// spot dagre kept free for that link, and into the callee's chip, so lines never cross a module.
// Each link gets its own lane in a gap; the calls of one link share it like a bus.

import dagre from '@dagrejs/dagre';
import type { NodeId } from './model';
import type { VisibleGraph, VisibleNode } from './graph-view';

export const METRICS = {
  chipHeight: 22,
  /** Distance between the tops of two chips. */
  row: 28,
  /** Space for the module's header strip (file name and stats). */
  header: 30,
  pad: 10,
  collapsedHeight: 30,
  /** Room on a chip for the kind icon on the left and the counter and LED on the right. */
  chipChrome: 58,
  /** Room in a module header for the stats on the right. */
  headerChrome: 92,
  minChip: 110,
  rankGap: 46,
  nodeGap: 20,
  gridGap: 26,
  /** Above this many connected modules, dagre's ranks get too wide to read: use the grid. */
  maxRanked: 40,
  /** Distance between two lanes in a gap between columns. */
  lane: 6,
} as const;

export interface Point {
  x: number;
  y: number;
}

export interface Board {
  /** Centre and size of every visible node, modules included. */
  placed: Map<NodeId, Placed>;
  /**
   * For calls between modules: the trace's corner points (absolute, source to target, without
   * the two ends). Calls without a route (inside a module, or in the grid) are left out.
   */
  routes: Map<string, Point[]>;
}

/** Centre and size of a placed node. */
export interface Placed {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Measure = (text: string, kind: 'chip' | 'head') => number;

interface Unit {
  id: NodeId;
  w: number;
  h: number;
  children: VisibleNode[];
  chipWidth: number;
}

/** Positions (centres) and sizes for every visible node, modules included. */
export function layoutModules(view: VisibleGraph, measure: Measure): Map<NodeId, Placed> {
  return layoutBoard(view, measure).placed;
}

/** Positions and sizes for every visible node, plus routes for the calls between modules. */
export function layoutBoard(view: VisibleGraph, measure: Measure): Board {
  const M = METRICS;
  const children = new Map<NodeId, VisibleNode[]>();
  for (const n of view.nodes) {
    if (n.parent === undefined) continue;
    const list = children.get(n.parent);
    if (list) list.push(n);
    else children.set(n.parent, [n]);
  }

  const units = new Map<NodeId, Unit>();
  for (const n of view.nodes) {
    if (n.parent !== undefined) continue;
    const kids = n.kind === 'file' && !n.collapsed ? (children.get(n.id) ?? []) : [];
    if (kids.length > 0) {
      const chipWidth = Math.max(
        M.minChip,
        ...kids.map((k) => Math.ceil(measure(k.label, 'chip')) + M.chipChrome),
      );
      const w = Math.max(
        chipWidth + 2 * M.pad,
        Math.ceil(measure(n.label, 'head')) + M.headerChrome,
      );
      const h = M.header + M.pad + (kids.length - 1) * M.row + M.chipHeight + M.pad;
      units.set(n.id, { id: n.id, w, h, children: kids, chipWidth: w - 2 * M.pad });
    } else {
      const kind = n.kind === 'file' ? 'head' : 'chip';
      const w = Math.max(
        M.minChip,
        Math.ceil(measure(n.label, kind)) + (kind === 'head' ? 40 : M.chipChrome),
      );
      const h = n.kind === 'file' ? M.collapsedHeight : M.chipHeight;
      units.set(n.id, { id: n.id, w, h, children: [], chipWidth: w });
    }
  }

  // Calls between units, by the module each end belongs to.
  const unitOf = new Map<NodeId, NodeId>();
  for (const n of view.nodes) unitOf.set(n.id, n.parent ?? n.id);
  const links = new Map<string, [NodeId, NodeId]>();
  for (const e of view.edges) {
    const a = unitOf.get(e.source);
    const b = unitOf.get(e.target);
    if (a === undefined || b === undefined || a === b) continue;
    links.set(`${a}\0${b}`, [a, b]);
  }
  const linked = new Set<NodeId>();
  for (const [a, b] of links.values()) {
    linked.add(a);
    linked.add(b);
  }
  if (linked.size > M.maxRanked) linked.clear();

  const centres = new Map<NodeId, { x: number; y: number }>();
  let width = 0;
  let bottom = 0;
  let linkPoints = new Map<string, Point[]>();
  if (linked.size > 0) {
    const g = new dagre.graphlib.Graph();
    g.setGraph({
      rankdir: 'LR',
      ranksep: M.rankGap,
      nodesep: M.nodeGap,
      edgesep: 10,
      marginx: 0,
      marginy: 0,
    });
    g.setDefaultEdgeLabel(() => ({}));
    for (const id of linked) {
      const u = units.get(id);
      if (u) g.setNode(id, { width: u.w, height: u.h });
    }
    for (const [a, b] of links.values()) g.setEdge(a, b);
    dagre.layout(g);
    for (const id of linked) {
      const p = g.node(id) as { x: number; y: number } | undefined;
      const u = units.get(id);
      if (!p || !u) continue;
      centres.set(id, { x: p.x, y: p.y });
      width = Math.max(width, p.x + u.w / 2);
      bottom = Math.max(bottom, p.y + u.h / 2);
    }
    linkPoints = new Map(
      [...links].map(([key, [a, b]]) => {
        const edge = g.edge(a, b) as { points?: Point[] } | undefined;
        return [key, edge?.points ?? []];
      }),
    );
  }

  // Unconnected units: rows below the connected part, about as wide as it (or a square).
  const loose = [...units.values()].filter((u) => !linked.has(u.id));
  if (loose.length > 0) {
    const area = loose.reduce((s, u) => s + (u.w + M.gridGap) * (u.h + M.gridGap), 0);
    // A wide grid, about the shape of an editor panel.
    const rowWidth = Math.max(width, Math.sqrt(area * 1.8), ...loose.map((u) => u.w));
    let x = 0;
    let y = linked.size > 0 ? bottom + M.rankGap : 0;
    let rowHeight = 0;
    for (const u of loose) {
      if (x > 0 && x + u.w > rowWidth) {
        x = 0;
        y += rowHeight + M.gridGap;
        rowHeight = 0;
      }
      centres.set(u.id, { x: x + u.w / 2, y: y + u.h / 2 });
      x += u.w + M.gridGap;
      rowHeight = Math.max(rowHeight, u.h);
    }
  }

  const placed = new Map<NodeId, Placed>();
  for (const u of units.values()) {
    const c = centres.get(u.id);
    if (!c) continue;
    placed.set(u.id, { x: c.x, y: c.y, w: u.w, h: u.h });
    const top = c.y - u.h / 2;
    u.children.forEach((child, i) => {
      placed.set(child.id, {
        x: c.x,
        y: top + M.header + M.pad + i * M.row + M.chipHeight / 2,
        w: u.chipWidth,
        h: M.chipHeight,
      });
    });
  }
  const routes =
    linkPoints.size > 0 ? routeCalls(view, placed, units, unitOf, linked, linkPoints) : new Map();
  return { placed, routes };
}

interface Column {
  centre: number;
  left: number;
  right: number;
}

/**
 * Routes calls between connected modules through the gaps between dagre's rank columns (see the
 * file comment). A call whose link dagre routed in a way this can't follow keeps no route (the
 * renderer then draws its default trace).
 */
function routeCalls(
  view: VisibleGraph,
  placed: Map<NodeId, Placed>,
  units: Map<NodeId, Unit>,
  unitOf: Map<NodeId, NodeId>,
  linked: Set<NodeId>,
  linkPoints: Map<string, Point[]>,
): Map<string, Point[]> {
  // Rank columns: in a left-to-right dagre layout, the modules of a rank share their centre x.
  const byCentre = new Map<number, Column>();
  const columnOf = new Map<NodeId, number>();
  for (const id of linked) {
    const p = placed.get(id);
    if (!p) continue;
    const key = Math.round(p.x);
    const col = byCentre.get(key) ?? { centre: p.x, left: Infinity, right: -Infinity };
    col.left = Math.min(col.left, p.x - p.w / 2);
    col.right = Math.max(col.right, p.x + p.w / 2);
    byCentre.set(key, col);
  }
  const columns = [...byCentre.values()].sort((a, b) => a.centre - b.centre);
  for (const id of linked) {
    const p = placed.get(id);
    if (p)
      columnOf.set(
        id,
        columns.findIndex((c) => Math.round(c.centre) === Math.round(p.x)),
      );
  }
  const gapCentre = (g: number): number =>
    ((columns[g]?.right ?? 0) + (columns[g + 1]?.left ?? 0)) / 2;
  const gapWidth = (g: number): number => (columns[g + 1]?.left ?? 0) - (columns[g]?.right ?? 0);

  // Each link's path at module level: the column it leaves, the columns it crosses (with the
  // free y dagre gave it there) and the column it enters.
  interface LinkPath {
    from: number;
    to: number;
    dir: 1 | -1;
    /** The y where the link crosses each column strictly between `from` and `to`, in order. */
    crossings: number[];
  }
  const paths = new Map<string, LinkPath>();
  for (const [key, points] of linkPoints) {
    const [a, b] = key.split('\0') as [NodeId, NodeId];
    const from = columnOf.get(a);
    const to = columnOf.get(b);
    if (from === undefined || to === undefined || from < 0 || to < 0 || from === to) continue;
    const dir = to > from ? 1 : -1;
    const inner = points.slice(1, -1);
    const crossings: number[] = [];
    let ok = true;
    for (let c = from + dir; c !== to; c += dir) {
      const col = columns[c];
      const hit = col && inner.find((p) => p.x >= col.left - 1 && p.x <= col.right + 1);
      if (!hit) {
        ok = false;
        break;
      }
      crossings.push(hit.y);
    }
    if (ok) paths.set(key, { from, to, dir, crossings });
  }

  // Lanes: every link that runs down a gap gets its own x there, ordered by height so that
  // neighbouring links cross as little as possible.
  const users = new Map<number, { key: string; y: number }[]>();
  for (const [key, path] of paths) {
    const [a, b] = key.split('\0') as [NodeId, NodeId];
    const ys = [placed.get(a)?.y ?? 0, ...path.crossings, placed.get(b)?.y ?? 0];
    let i = 0;
    for (let c = path.from; c !== path.to; c += path.dir) {
      const gap = Math.min(c, c + path.dir);
      const list = users.get(gap) ?? [];
      list.push({ key, y: Math.min(ys[i] ?? 0, ys[i + 1] ?? 0) });
      users.set(gap, list);
      i++;
    }
  }
  const laneX = new Map<string, number>();
  for (const [gap, list] of users) {
    list.sort((p, q) => p.y - q.y || (p.key < q.key ? -1 : 1));
    const n = list.length;
    const step = n > 1 ? Math.min(METRICS.lane, Math.max(0, gapWidth(gap) - 12) / (n - 1)) : 0;
    list.forEach(({ key }, i) => {
      laneX.set(`${gap}\0${key}`, gapCentre(gap) + (i - (n - 1) / 2) * step);
    });
  }

  const routes = new Map<string, Point[]>();
  for (const e of view.edges) {
    const a = unitOf.get(e.source);
    const b = unitOf.get(e.target);
    if (a === undefined || b === undefined || a === b) continue;
    const key = `${a}\0${b}`;
    const path = paths.get(key);
    const start = placed.get(e.source);
    const end = placed.get(e.target);
    if (!path || !start || !end || !units.has(a) || !units.has(b)) continue;
    const points: Point[] = [];
    let y = start.y;
    let i = 0;
    for (let c = path.from; c !== path.to; c += path.dir) {
      const gap = Math.min(c, c + path.dir);
      const x = laneX.get(`${gap}\0${key}`) ?? gapCentre(gap);
      const next = c + path.dir === path.to ? end.y : (path.crossings[i] ?? end.y);
      push(points, { x, y });
      push(points, { x, y: next });
      y = next;
      i++;
    }
    routes.set(e.id, points);
  }
  return routes;
}

/** Appends `p` unless it repeats the last point. */
function push(points: Point[], p: Point): void {
  const last = points[points.length - 1];
  if (!last || Math.abs(last.x - p.x) > 0.01 || Math.abs(last.y - p.y) > 0.01) points.push(p);
}

/** The chip label: a kind mark, then the name. */
export function chipLabel(name: string): string {
  const short = name.slice(name.lastIndexOf('.') + 1);
  const mark =
    short === '__init__' || short === 'constructor' || short === 'new'
      ? '+'
      : name.includes('.')
        ? '◆'
        : 'ƒ';
  return `${mark} ${name}`;
}
