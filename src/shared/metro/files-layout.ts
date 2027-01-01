// The files map: each folder is a line, each file a station. Folders that call each other meet at
// an interchange. The lines form a tree (the strongest links between folders), laid out as rows:
// a branch leaves its parent line, drops at 45° or straight down, and runs on to the right.
// Branches further away leave earlier, so lines never cross. Pure.

import type { NodeId } from '../model';
import type { VisibleGraph } from '../graph-view';
import { folderLines, type FolderLine } from './folders';
import { emptyBounds, grow, HUB, lengthOf, type Line, type Measure, type Scene } from './scene';

const ROW = 92;
const STUB = 26;
const PLATE_PAD = 16;
const HUB_ROOM = 34;
const BEND = 30;
/** Stations are spread out on short lines and packed on long ones. */
const GAP = { min: 14, max: 40, line: 660 } as const;

interface Folder extends FolderLine {
  index: number;
  plate: number;
  gap: number;
  /** Children, nearest row first. */
  branches: Folder[];
  parent?: Folder;
  row: number;
}

export function layoutFiles(view: VisibleGraph, measure: Measure): Scene {
  const files = view.nodes.filter((n) => n.kind === 'file');
  const labels = new Map(files.map((f) => [f.id, f.label.slice(f.label.lastIndexOf('/') + 1)]));
  const folders = folderLines(files.map((f) => f.id)).map((f, index): Folder => ({
    ...f,
    index,
    plate: measure(f.label, 'plate') + PLATE_PAD,
    gap: Math.min(GAP.max, Math.max(GAP.min, GAP.line / f.files.length)),
    branches: [],
    row: 0,
  }));
  const folderOf = new Map<NodeId, Folder>();
  for (const folder of folders) for (const file of folder.files) folderOf.set(file, folder);

  // Calls between each pair of folders, and between each file and the other folders.
  const between = new Map<string, { a: Folder; b: Folder; weight: number }>();
  const links = new Map<NodeId, Map<Folder, number>>();
  const link = (file: NodeId, to: Folder, weight: number): void => {
    const map = links.get(file) ?? new Map<Folder, number>();
    map.set(to, (map.get(to) ?? 0) + weight);
    links.set(file, map);
  };
  for (const edge of view.edges) {
    const a = folderOf.get(edge.source);
    const b = folderOf.get(edge.target);
    if (!a || !b || a === b) continue;
    link(edge.source, b, edge.weight);
    link(edge.target, a, edge.weight);
    const [low, high] = a.index < b.index ? [a, b] : [b, a];
    const key = `${low.index}|${high.index}`;
    const entry = between.get(key);
    if (entry) entry.weight += edge.weight;
    else between.set(key, { a: low, b: high, weight: edge.weight });
  }

  const scene: Scene = {
    kind: 'files',
    lines: folders.map((f) => ({ points: [], colour: f.index })),
    stations: new Map(),
    plates: [],
    hubs: [],
    bounds: emptyBounds(),
  };

  const networks = strongestTrees(folders, [...between.values()]);
  let top = 0;
  const loose: Folder[] = [];
  for (const root of networks) {
    if (root.branches.length === 0) {
      loose.push(root);
      continue;
    }
    // Branches go above and below the root line, kept about equally tall.
    const above: Folder[] = [];
    const below: Folder[] = [];
    let high = 0;
    let low = 0;
    for (const branch of root.branches) {
      const rows = rowsOf(branch);
      if (low <= high) {
        below.push(branch);
        low += rows;
      } else {
        above.push(branch);
        high += rows;
      }
    }
    place(root, above, below, 0, top + high * ROW);
    top += (high + low + 1) * ROW;
  }
  // Folders with no calls to others share rows underneath.
  const width = Math.max(900, scene.bounds.x2);
  let x = 0;
  for (const folder of loose) {
    const wide = STUB + folder.plate + folder.gap * (folder.files.length + 1);
    if (x > 0 && x + wide > width) {
      x = 0;
      top += ROW;
    }
    place(folder, [], [], x, top);
    x += wide + 40;
  }
  if (scene.stations.size === 0) scene.bounds = { x1: 0, y1: 0, x2: 1, y2: 1 };
  return scene;

  /** Lays one line out from (x0, y); `joint` is where it leaves its parent. */
  function place(
    folder: Folder,
    above: Folder[],
    below: Folder[],
    x0: number,
    y: number,
    joint?: { x: number; y: number; at: number },
  ): void {
    const line = scene.lines[folder.index] as Line;
    let lead: { x: number; y: number }[];
    let start: number;
    if (joint && folder.parent) {
      line.parent = { line: folder.parent.index, at: joint.at };
      const dy = Math.abs(y - joint.y);
      const sign = Math.sign(y - joint.y);
      const bend = dy <= ROW ? dy : BEND;
      lead = [{ x: joint.x, y: joint.y }];
      if (dy > bend) lead.push({ x: joint.x, y: y - sign * bend });
      start = joint.x + bend;
      lead.push({ x: start, y });
      start += 8;
    } else {
      lead = [{ x: x0, y }];
      start = x0 + STUB / 2;
    }
    scene.plates.push({
      text: folder.label,
      point: { x: start + folder.plate / 2, y },
      width: folder.plate,
      colour: folder.index,
      id: folder.id,
    });
    const leadLength = lengthOf(lead) - (lead[lead.length - 1] as { x: number }).x;

    // Interchanges, furthest branch first; above and below share them.
    const slots = Math.max(above.length, below.length);
    const slotOf = new Map<Folder, number>();
    for (const side of [above, below]) {
      side.forEach((branch, i) => slotOf.set(branch, side.length - 1 - i));
    }
    const order = [...folder.files].sort(
      (a, b) => wish(a, folder, slotOf) - wish(b, folder, slotOf) || (a < b ? -1 : 1),
    );
    const joints: number[] = [];
    let cursor = start + folder.plate + Math.max(18, folder.gap * 0.6);
    let used = 0;
    for (let slot = 0; slot <= slots; slot++) {
      // Spread the files over the stretches between interchanges.
      const until =
        slot === slots ? order.length : Math.round(((slot + 1) * order.length) / (slots + 2.5));
      for (; used < until; used++) {
        const id = order[used] as NodeId;
        scene.stations.set(id, {
          id,
          line: folder.index,
          at: leadLength + cursor,
          point: { x: cursor, y },
          label: labels.get(id) ?? id,
          side: used % 2 === 0 ? 'up' : 'down',
          reach: HUB / 2,
        });
        cursor += folder.gap;
      }
      if (slot < slots) {
        const room = Math.max(0, HUB_ROOM - folder.gap);
        joints.push(cursor + room / 2);
        scene.hubs.push({ point: { x: cursor + room / 2, y }, height: HUB });
        cursor += Math.max(folder.gap, HUB_ROOM);
      }
    }
    line.points = [...lead, { x: cursor - folder.gap * 0.4, y }];
    for (const p of line.points) grow(scene.bounds, p.x, p.y - 40, p.x, p.y + 40);

    for (const [side, sign] of [
      [above, -1],
      [below, 1],
    ] as const) {
      let row = 1;
      for (const branch of side) {
        const at = joints[slotOf.get(branch) ?? 0] ?? start;
        const far = branch.branches;
        place(branch, sign < 0 ? far : [], sign < 0 ? [] : far, 0, y + sign * row * ROW, {
          x: at,
          y,
          at: leadLength + at,
        });
        row += rowsOf(branch);
      }
    }
  }

  /** Files sit near the interchange their calls go through; the unconnected ones at the end. */
  function wish(file: NodeId, folder: Folder, slotOf: ReadonlyMap<Folder, number>): number {
    let sum = 0;
    let weight = 0;
    for (const [to, w] of links.get(file) ?? []) {
      const branch = branchToward(folder, to);
      sum += w * (branch === undefined ? -1 : (slotOf.get(branch) ?? 0) + 0.5);
      weight += w;
    }
    return weight === 0 ? 1e6 : sum / weight;
  }
}

/** The branch of `folder` that leads to `target`, or undefined when that is back up. */
function branchToward(folder: Folder, target: Folder): Folder | undefined {
  let at: Folder | undefined = target;
  while (at && at.parent !== folder) at = at.parent;
  return at;
}

function rowsOf(folder: Folder): number {
  return 1 + folder.branches.reduce((rows, b) => rows + rowsOf(b), 0);
}

function distanceToFurthest(start: Folder, near: ReadonlyMap<Folder, readonly Folder[]>): number {
  const steps = new Map([[start, 0]]);
  let furthest = 0;
  for (const [folder, distance] of steps) {
    furthest = distance;
    for (const next of near.get(folder) ?? []) {
      if (!steps.has(next)) steps.set(next, distance + 1);
    }
  }
  return furthest;
}

/** Links folders by their strongest connections, without loops. Biggest network first. */
function strongestTrees(
  folders: readonly Folder[],
  pairs: { a: Folder; b: Folder; weight: number }[],
): Folder[] {
  const group = new Map(folders.map((f) => [f, f]));
  const find = (f: Folder): Folder => {
    let at = f;
    while (group.get(at) !== at) at = group.get(at) as Folder;
    return at;
  };
  const near = new Map<Folder, Folder[]>(folders.map((f) => [f, []]));
  const strength = new Map<Folder, number>();
  for (const { a, b, weight } of pairs) {
    for (const f of [a, b]) strength.set(f, (strength.get(f) ?? 0) + weight);
  }
  for (const { a, b } of [...pairs].sort((p, q) => q.weight - p.weight)) {
    if (find(a) === find(b)) continue;
    group.set(find(a), find(b));
    near.get(a)?.push(b);
    near.get(b)?.push(a);
  }
  // Start in the middle of each network: fewer branches off branches, so a narrower map.
  const reach = new Map(folders.map((f) => [f, distanceToFurthest(f, near)]));
  const byStrength = [...folders].sort(
    (a, b) =>
      (reach.get(a) ?? 0) - (reach.get(b) ?? 0) ||
      (near.get(b)?.length ?? 0) - (near.get(a)?.length ?? 0) ||
      (strength.get(b) ?? 0) - (strength.get(a) ?? 0) ||
      b.files.length - a.files.length,
  );
  const seen = new Set<Folder>();
  const roots: Folder[] = [];
  const visit = (folder: Folder): void => {
    for (const next of near.get(folder) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      next.parent = folder;
      folder.branches.push(next);
      visit(next);
    }
  };
  for (const folder of byStrength) {
    if (seen.has(folder)) continue;
    seen.add(folder);
    roots.push(folder);
    visit(folder);
  }
  return roots.sort((a, b) => rowsOf(b) - rowsOf(a));
}
