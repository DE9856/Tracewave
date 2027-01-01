// The functions map: every function is a station, every file has its own colour. Calls form a
// tree that grows to the right; a caller stays level with one of the functions it calls and the
// others branch off at 45°. A function with several callers sits on the line of the nearest one,
// and rides from the others follow the tracks there. Functions without calls share a line per
// file underneath. Pure.

import type { NodeId } from '../model';
import type { VisibleGraph, VisibleNode } from '../graph-view';
import {
  emptyBounds,
  grow,
  HUB,
  lengthOf,
  type Line,
  type Measure,
  type Point,
  type Scene,
  type Side,
} from './scene';

const ROW = 84;
const TREE_GAP = 26;
const STUB = 14;
const PLATE_PAD = 16;
/** Distance between parallel lines leaving one station. */
const LANE = 14;
const BEND = 22;
const LABEL_ROOM = 12;

interface Node {
  id: NodeId;
  file: string;
  label: string;
  half: number;
  depth: number;
  children: Node[];
  parent?: Node;
  x: number;
  y: number;
  line: number;
  /** This node's track carries its file's name plate. */
  plate: number;
}

export function layoutFunctions(
  view: VisibleGraph,
  measure: Measure,
  /** Palette index of a file. */
  colourOf: (file: string) => number,
): Scene {
  const nodes = new Map<NodeId, Node>();
  for (const n of view.nodes) {
    if (n.kind !== 'function') continue;
    const label = shortName(n);
    nodes.set(n.id, {
      id: n.id,
      file: n.parent ?? n.id.split('::')[0] ?? '',
      label,
      half: measure(label, 'station') / 2,
      depth: 0,
      children: [],
      x: 0,
      y: 0,
      line: -1,
      plate: 0,
    });
  }
  const calls = new Map<Node, Node[]>();
  const callers = new Map<Node, number>();
  for (const edge of view.edges) {
    const a = nodes.get(edge.source);
    const b = nodes.get(edge.target);
    if (!a || !b || a === b) continue;
    const list = calls.get(a);
    if (list) list.push(b);
    else calls.set(a, [b]);
    callers.set(b, (callers.get(b) ?? 0) + 1);
  }

  const { roots, alone } = growTrees([...nodes.values()], calls, callers);
  const scene: Scene = {
    kind: 'functions',
    lines: [],
    stations: new Map(),
    plates: [],
    hubs: [],
    bounds: emptyBounds(),
  };
  const plateWidth = (file: string): number => measure(baseName(file), 'plate') + PLATE_PAD;
  const named = new Set<string>();

  let y = 0;
  let rowX = 0;
  for (const root of roots) {
    // Plain chains share a row while they fit under the first tree.
    const chain = isChain(root);
    const width = chain ? chainWidth(root) : 0;
    if (rowX > 0 && (!chain || rowX + width > Math.max(760, scene.bounds.x2))) {
      rowX = 0;
      y += ROW;
    }
    const next = placeTree(root, rowX, y);
    if (chain) rowX = next.x + 34;
    else y = next.y + TREE_GAP;
  }
  if (rowX > 0) y += ROW;

  // Functions that call nothing and aren't called: one line per file, wrapped to the map's width.
  const wrap = Math.max(760, scene.bounds.x2);
  const byFile = new Map<string, Node[]>();
  for (const node of alone) {
    const list = byFile.get(node.file);
    if (list) list.push(node);
    else byFile.set(node.file, [node]);
  }
  let x = 0;
  for (const [file, list] of byFile) {
    const plate = plateWidth(file);
    const width = STUB + plate + list.reduce((w, n) => w + n.half * 2 + 22, 30);
    if (x > 0 && x + width > wrap) {
      x = 0;
      y += ROW;
    }
    while (list.length > 0) {
      const line = scene.lines.length;
      const colour = colourOf(file);
      scene.plates.push({
        text: baseName(file),
        point: { x: x + STUB + plate / 2, y },
        width: plate,
        colour,
        id: file,
      });
      const start = x;
      let at = x + STUB + plate + 14;
      let end = at;
      while (list.length > 0) {
        const node = list[0] as Node;
        if (end > at - 1 && at + node.half * 2 > wrap && end !== x + STUB + plate + 14) break;
        list.shift();
        at += node.half;
        addStation(node, line, at - start, { x: at, y }, 'down');
        end = at;
        at += node.half + 22;
      }
      scene.lines.push({
        points: [
          { x: start, y },
          { x: end + 10, y },
        ],
        colour,
      });
      grow(scene.bounds, start, y - 24, at, y + 40);
      if (list.length > 0) {
        x = 0;
        y += ROW;
      } else {
        x = at + 30;
      }
    }
  }
  if (scene.stations.size === 0) scene.bounds = { x1: 0, y1: 0, x2: 1, y2: 1 };
  return scene;

  function addStation(node: Node, line: number, at: number, point: Point, side: Side): void {
    const up = node.children.some((c) => c.y < node.y);
    const down = node.children.some((c) => c.y > node.y);
    const reach = HUB / 2 + ((side === 'up' ? up : down) ? LANE : 0);
    scene.stations.set(node.id, { id: node.id, line, at, point, label: node.label, side, reach });
  }

  function chainWidth(root: Node): number {
    let width = STUB + 40;
    const seen = new Set(named);
    for (let node: Node | undefined = root; node; node = node.children[0]) {
      width += node.half * 2 + 50 + (seen.has(node.file) ? 0 : plateWidth(node.file) + 30);
      seen.add(node.file);
    }
    return width;
  }

  function placeTree(root: Node, left: number, top: number): { x: number; y: number } {
    // Rows: each leaf gets one; a caller sits level with its middle child.
    let row = 0;
    const levels: Node[][] = [];
    const setRows = (node: Node): void => {
      (levels[node.depth] ??= []).push(node);
      if (node.children.length === 0) {
        node.y = top + row++ * ROW;
        return;
      }
      for (const child of node.children) setRows(child);
      node.y = (node.children[(node.children.length - 1) >> 1] as Node).y;
    };
    setRows(root);
    // Each file's name goes on the first track into it.
    const queue = [root];
    for (const node of queue) {
      if (!named.has(node.file)) {
        named.add(node.file);
        node.plate = plateWidth(node.file);
      }
      queue.push(...node.children);
    }
    // Columns: wide enough for both labels, the 45° bends and any name plate.
    let columnX = left + STUB + (root.plate > 0 ? root.plate : 10) + 18 + root.half;
    root.x = columnX;
    for (let d = 1; d < levels.length; d++) {
      let gap = 0;
      for (const node of levels[d] ?? []) {
        const caller = node.parent as Node;
        const dy = Math.abs(node.y - caller.y);
        const turn = dy === 0 ? 0 : dy <= ROW * 2 ? dy : BEND * 2;
        const before = caller.half + LABEL_ROOM;
        const after = node.plate > 0 ? node.plate + 22 : 0;
        const clear = dy === 0 ? 0 : labelClearance(caller);
        gap = Math.max(
          gap,
          before + turn + Math.max(after, 18, clear) + 12,
          caller.half + node.half + 26,
        );
      }
      columnX += gap;
      for (const node of levels[d] ?? []) node.x = columnX;
    }

    root.line = scene.lines.length;
    const rootColour = colourOf(root.file);
    scene.lines.push({
      points: [
        { x: left, y: root.y },
        { x: root.x, y: root.y },
      ],
      colour: rootColour,
    });
    addStation(root, root.line, root.x - left, { x: root.x, y: root.y }, 'down');
    if (root.plate > 0) {
      const point = { x: left + STUB + root.plate / 2, y: root.y };
      plate(root, point, rootColour);
    }
    grow(scene.bounds, left, root.y - 40, root.x + root.half, root.y + 44);
    branch(root, 'down');
    const last = levels[levels.length - 1] ?? [];
    return { x: Math.max(...last.map((n) => n.x + n.half)), y: top + row * ROW };
  }

  function plate(node: Node, point: Point, colour: number): void {
    scene.plates.push({
      text: baseName(node.file),
      point,
      width: node.plate,
      colour,
      id: node.file,
    });
  }

  function branch(caller: Node, side: Side): void {
    if (caller.children.length === 0) return;
    const from = scene.lines[caller.line] as Line;
    const at = lengthOf(from.points);
    const up = caller.children.some((c) => c.y < caller.y);
    const down = caller.children.some((c) => c.y > caller.y);
    if (caller.children.length > 1) {
      // The pill reaches over the lanes that leave it.
      const top = up ? LANE : 0;
      const bottom = down ? LANE : 0;
      scene.hubs.push({
        point: { x: caller.x, y: caller.y + (bottom - top) / 2 },
        height: HUB + top + bottom,
      });
    }
    // Labels stay clear of the lines that branch off: on the outer side of a branch, and for the
    // function level with its caller, on the side with no branches.
    const sideOf = (child: Node): Side =>
      child.y < caller.y
        ? 'up'
        : child.y > caller.y
          ? 'down'
          : up && down
            ? 'down'
            : down
              ? 'up'
              : up
                ? 'down'
                : side;
    const clear = labelClearance(caller);
    // Furthest first, so nearer lines are drawn over the stretch they share.
    const order = [...caller.children].sort(
      (a, b) => Math.abs(b.y - caller.y) - Math.abs(a.y - caller.y),
    );
    for (const child of order) {
      const offset = Math.sign(child.y - caller.y) * LANE;
      const y0 = caller.y + offset;
      const dy = Math.abs(child.y - y0);
      const sign = Math.sign(child.y - y0);
      const points: Point[] = [{ x: caller.x, y: caller.y }];
      // Every branch ends its turn at the same x, just before its station or name plate.
      const end = child.x - Math.max(clear, 18 + (child.plate > 0 ? child.plate + 10 : 0));
      if (offset === 0) {
        points.push({ x: child.x, y: child.y });
      } else {
        points.push({ x: caller.x, y: y0 });
        const first = caller.x + caller.half + LABEL_ROOM;
        if (end - dy >= first) {
          points.push({ x: end - dy, y: y0 }, { x: end, y: child.y });
        } else {
          // Too far for 45° all the way: turn into a straight drop right after the caller.
          points.push(
            { x: first, y: y0 },
            { x: first + BEND, y: y0 + sign * BEND },
            { x: first + BEND, y: child.y - sign * BEND },
            { x: first + BEND * 2, y: child.y },
          );
        }
        points.push({ x: child.x, y: child.y });
      }
      const colour = colourOf(child.file);
      child.line = scene.lines.length;
      scene.lines.push({ points, colour, parent: { line: caller.line, at } });
      addStation(child, child.line, lengthOf(points), { x: child.x, y: child.y }, sideOf(child));
      if (child.plate > 0) {
        plate(child, { x: child.x - 18 - child.plate / 2, y: child.y }, colour);
      }
      grow(scene.bounds, caller.x, child.y - 40, child.x + child.half, child.y + 44);
    }
    for (const child of caller.children) branch(child, sideOf(child));
  }
}

/**
 * With branches both above and below, the label of the function level with the caller sits under
 * its station: branches must have left its height before the label starts.
 */
function labelClearance(caller: Node): number {
  const straight = caller.children.find((c) => c.y === caller.y);
  const both =
    caller.children.some((c) => c.y < caller.y) && caller.children.some((c) => c.y > caller.y);
  return both && straight ? straight.half - 12 : 0;
}

function isChain(root: Node): boolean {
  let node: Node | undefined = root;
  while (node && node.children.length === 1) node = node.children[0];
  return node?.children.length === 0;
}

/** Trees of calls, biggest first, and the functions with no calls at all. */
function growTrees(
  nodes: readonly Node[],
  calls: ReadonlyMap<Node, readonly Node[]>,
  callers: ReadonlyMap<Node, number>,
): { roots: Node[]; alone: Node[] } {
  const reach = new Map<Node, number>();
  const count = (start: Node): number => {
    const seen = new Set([start]);
    for (const node of seen) for (const next of calls.get(node) ?? []) seen.add(next);
    return seen.size;
  };
  const alone = nodes.filter((n) => !calls.has(n) && !callers.has(n));
  const linked = nodes.filter((n) => calls.has(n) || callers.has(n));
  for (const n of linked) if (!callers.has(n)) reach.set(n, count(n));
  const starts = [...reach.keys()].sort((a, b) => (reach.get(b) ?? 0) - (reach.get(a) ?? 0));
  const taken = new Set<Node>();
  const roots: Node[] = [];
  const grow = (root: Node): void => {
    taken.add(root);
    roots.push(root);
    const queue = [root];
    for (const node of queue) {
      for (const next of calls.get(node) ?? []) {
        if (taken.has(next)) continue;
        taken.add(next);
        next.parent = node;
        next.depth = node.depth + 1;
        node.children.push(next);
        queue.push(next);
      }
    }
  };
  for (const start of starts) grow(start);
  // What is left only calls itself in circles: start with whoever calls the most.
  const rest = linked
    .filter((n) => !taken.has(n))
    .sort((a, b) => (calls.get(b)?.length ?? 0) - (calls.get(a)?.length ?? 0));
  for (const node of rest) if (!taken.has(node)) grow(node);
  // A caller whose callees all sit on other lines already has no track of its own.
  return {
    roots: roots.filter((r) => r.children.length > 0),
    alone: [...alone, ...roots.filter((r) => r.children.length === 0)],
  };
}

export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** "Formatter.row" stays; "a.b.<locals>.c" and the like keep their last two parts. */
function shortName(node: VisibleNode): string {
  const parts = node.label.split('.').filter((p) => p !== '<locals>');
  const name = parts.slice(-2).join('.');
  return name.length > 26 ? `${name.slice(0, 25)}…` : name;
}
