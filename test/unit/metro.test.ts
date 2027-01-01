import * as assert from 'node:assert/strict';
import { pyBasicGraph, syntheticGraph } from '../../src/core/demo';
import { GraphIndex } from '../../src/shared/graph-view';
import type { Graph } from '../../src/shared/model';
import { layoutFiles } from '../../src/shared/metro/files-layout';
import { folderLines, MAX_LINES } from '../../src/shared/metro/folders';
import { layoutFunctions } from '../../src/shared/metro/functions-layout';
import { lineBlocks, placeLabels } from '../../src/shared/metro/labels';
import {
  litAt,
  pace,
  pickNext,
  planRide,
  ridePaced,
  rideTime,
  routeOf,
} from '../../src/shared/metro/ride';
import {
  leg,
  lengthOf,
  NAME_GAP,
  pieceLength,
  piecePoints,
  pointAt,
  slice,
  type Piece,
  type Point,
  type Scene,
} from '../../src/shared/metro/scene';

const measure = (text: string): number => text.length * 7.5;

function functionsOf(graph: Graph): Scene {
  const index = new GraphIndex(graph);
  const files = index.files().map((f) => f.id);
  return layoutFunctions(index.visible(new Set(files)), measure, (f) => files.indexOf(f));
}

const filesOf = (graph: Graph): Scene =>
  layoutFiles(new GraphIndex(graph).visible(new Set()), measure);

const synthetic = (files: number, each: number): Graph =>
  syntheticGraph({ files, functionsPerFile: each, callsPerFunction: 1.5 });

const near = (a: Point | undefined, b: Point | undefined, message?: string): void => {
  assert.ok(a && b, message);
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 0.5, `${message}: ${JSON.stringify([a, b])}`);
};

/** Every station sits on its line, every branch starts on its parent. */
function checkScene(scene: Scene): void {
  for (const s of scene.stations.values()) {
    near(pointAt(scene.lines[s.line]?.points ?? [], s.at), s.point, `station ${s.id}`);
    assert.ok(s.at <= lengthOf(scene.lines[s.line]?.points ?? []) + 0.5);
  }
  for (const line of scene.lines) {
    if (!line.parent) continue;
    const parent = scene.lines[line.parent.line];
    near(pointAt(parent?.points ?? [], line.parent.at), line.points[0], 'branch start');
  }
}

/** A route has no gaps: the train never jumps. */
function checkRoute(scene: Scene, pieces: readonly Piece[]): void {
  for (let i = 1; i < pieces.length; i++) {
    const before = piecePoints(scene, pieces[i - 1] as Piece);
    near(before[before.length - 1], piecePoints(scene, pieces[i] as Piece)[0], 'route gap');
  }
}

/** Proper crossings between segments of different lines (shared ends and overlaps don't count). */
function crossings(scene: Scene): number {
  const segments = scene.lines.flatMap((line, index) =>
    line.points.slice(1).map((b, i) => ({ index, a: line.points[i] as Point, b })),
  );
  const side = (a: Point, b: Point, p: Point): number =>
    Math.sign(Math.round(((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) * 100));
  let count = 0;
  segments.forEach((s, i) => {
    for (const t of segments.slice(i + 1)) {
      if (s.index === t.index) continue;
      if (
        side(s.a, s.b, t.a) * side(s.a, s.b, t.b) < 0 &&
        side(t.a, t.b, s.a) * side(t.a, t.b, s.b) < 0
      ) {
        count++;
      }
    }
  });
  return count;
}

describe('metro layout', () => {
  it('draws every function and names every file', () => {
    const scene = functionsOf(pyBasicGraph());
    assert.equal(scene.stations.size, 12);
    assert.deepEqual(
      new Set(scene.plates.map((p) => p.text)),
      new Set(['main.py', 'orders.py', 'pricing.py', 'report.py']),
    );
    checkScene(scene);
    assert.equal(crossings(scene), 0);
  });

  it('draws every file once, on at most MAX_LINES lines that never cross', () => {
    for (const graph of [pyBasicGraph(), synthetic(120, 5), synthetic(37, 3)]) {
      const scene = filesOf(graph);
      assert.equal(scene.stations.size, graph.nodes.filter((n) => n.kind === 'file').length);
      assert.ok(scene.lines.length <= MAX_LINES);
      checkScene(scene);
      assert.equal(crossings(scene), 0);
    }
  });

  it('keeps big function maps consistent', () => {
    const scene = functionsOf(synthetic(20, 12));
    assert.equal(scene.stations.size, 240);
    checkScene(scene);
  });

  it('keeps function labels apart', () => {
    for (const graph of [pyBasicGraph(), synthetic(20, 12)]) {
      const scene = functionsOf(graph);
      const rows = new Map<number, { x1: number; x2: number }[]>();
      for (const s of scene.stations.values()) {
        const y = s.point.y + (s.side === 'up' ? -1 : 1) * (s.reach + NAME_GAP);
        const half = measure(s.label) / 2;
        const box = { x1: s.point.x - half, x2: s.point.x + half };
        for (const [other, boxes] of rows) {
          if (Math.abs(other - y) >= 14) continue;
          for (const b of boxes) {
            assert.ok(b.x2 <= box.x1 + 1 || b.x1 >= box.x2 - 1, `label ${s.label} overlaps`);
          }
        }
        rows.set(y, [...(rows.get(y) ?? []), box]);
      }
    }
  });

  it('handles empty maps and functions that only call each other', () => {
    assert.equal(functionsOf({ nodes: [], edges: [] }).stations.size, 0);
    assert.equal(filesOf({ nodes: [], edges: [] }).stations.size, 0);
    const graph = pyBasicGraph();
    const main = 'main.py::main';
    graph.edges.push({
      id: 'loop',
      from: 'shop/pricing.py::tax',
      to: main,
      origin: 'runtime',
    });
    const scene = functionsOf(graph);
    assert.equal(scene.stations.size, 12);
    checkScene(scene);
  });
});

describe('folderLines', () => {
  it('names folders, and tells same-named ones apart', () => {
    const many = (folder: string): string[] =>
      Array.from({ length: 12 }, (_, i) => `${folder}/f${i}.py`);
    const lines = folderLines(['a.py', ...many('api/util'), ...many('web/util')]);
    assert.deepEqual(lines.map((l) => l.label).sort(), ['api/util', 'root files', 'web/util']);
  });

  it('never makes more than MAX_LINES', () => {
    const files = Array.from({ length: 400 }, (_, i) => `p${i % 40}/f${i}.py`);
    const lines = folderLines(files);
    assert.ok(lines.length <= MAX_LINES);
    assert.equal(lines.flatMap((l) => l.files).length, 400);
  });
});

describe('train rides', () => {
  const scene = functionsOf(pyBasicGraph());
  const main = 'main.py::main';
  const summarize = 'shop/report.py::summarize';
  const total = 'shop/pricing.py::total';
  const tax = 'shop/pricing.py::tax';
  const discount = 'shop/pricing.py::apply_discount';

  it('slices polylines in both directions', () => {
    const line = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ];
    assert.deepEqual(slice(line, 5, 15), [
      { x: 5, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 5 },
    ]);
    assert.deepEqual(slice(line, 15, 5), slice(line, 5, 15).reverse());
  });

  it('follows drawn lines without gaps, for every pair of stations', () => {
    for (const s of [scene, filesOf(synthetic(60, 3))]) {
      const ids = [...s.stations.keys()];
      for (const a of ids) {
        for (const b of ids) {
          if (a === b) continue;
          const pieces = leg(s, a, b);
          checkRoute(s, pieces);
          const first = piecePoints(s, pieces[0] as Piece);
          const last = piecePoints(s, pieces[pieces.length - 1] as Piece);
          near(first[0], s.stations.get(a)?.point, 'starts at caller');
          near(last[last.length - 1], s.stations.get(b)?.point, 'ends at callee');
        }
      }
    }
  });

  it('goes back to the shared caller, then out to the next function', () => {
    const ride = planRide(scene, [main, summarize, total, tax], [main, summarize, total, discount]);
    const length = (p: readonly Piece[]): number => p.reduce((t, x) => t + pieceLength(x), 0);
    const shared = length(routeOf(scene, [main, summarize, total]));
    assert.ok(Math.abs(ride.shared - shared) < 0.01);
    assert.ok(Math.abs(length(litAt(ride, 0)) - ride.fromLength) < 0.01);
    assert.ok(Math.abs(length(litAt(ride, 1)) - ride.toLength) < 0.01);
    const turn = (ride.fromLength - ride.shared) / ride.length;
    assert.ok(Math.abs(length(litAt(ride, turn)) - shared) < 0.01);
  });

  it('moves in small steps', () => {
    const ride = planRide(scene, [main, summarize, total, tax], [main]);
    let before: Point | undefined;
    for (let i = 0; i <= 200; i++) {
      const lit = litAt(ride, i / 200);
      const points = piecePoints(scene, lit[lit.length - 1] as Piece);
      const head = points[points.length - 1] as Point;
      if (before) assert.ok(Math.hypot(head.x - before.x, head.y - before.y) <= ride.length / 190);
      before = head;
    }
  });

  it('rides call by call when slow and hops to the busiest stack when fast', () => {
    const k = (key: string): { key: string } => ({ key });
    assert.equal(pickNext([]).next, undefined);
    const slow = pickNext([k('a'), k('b')]);
    assert.deepEqual([slow.next?.key, slow.rest.length, slow.busy], ['a', 1, false]);
    const fast = pickNext(['a', 'b', 'a', 'c', 'b', 'a'].map(k));
    assert.deepEqual([fast.next?.key, fast.rest.length, fast.busy], ['a', 0, true]);
    assert.equal(pickNext(['', 'a', '', '', 'b', ''].map(k)).next?.key, 'b');
    assert.equal(pickNext(['', '', '', ''].map(k)).next?.key, '');
  });
});

describe('train pace', () => {
  it('takes its time when it keeps up, and hurries when it is late', () => {
    assert.equal(pace(0), 1);
    assert.equal(ridePaced(400, 0), rideTime(400));
    assert.ok(pace(300) < 1 && pace(300) > pace(600));
    assert.equal(pace(5000), pace(600), 'never faster than full speed');
    assert.ok(ridePaced(1, 5000) >= 180, 'a hop stays visible');
  });

  it('stays close to a program that calls something every 600 ms', () => {
    const DWELL = 380;
    for (const length of [60, 250, 650]) {
      let free = 0;
      let worst = 0;
      for (let call = 0; call < 50; call++) {
        const at = call * 600;
        const start = Math.max(at, free);
        const arrived = start + ridePaced(length, start - at);
        worst = Math.max(worst, arrived - at);
        free = arrived + DWELL * pace(arrived - (at + 600));
      }
      assert.ok(worst < 1150, `${length}: ${Math.round(worst)} ms behind`);
    }
  });
});

describe('file names', () => {
  const label = (x: number, width = 60): Parameters<typeof placeLabels>[0][number] => ({
    at: { x, y: 0 },
    width,
    height: 17,
    side: 'up',
  });

  it('puts the second of two neighbours below, and leaves out a third', () => {
    const placed = placeLabels([label(0), label(20), label(40)], [], 12);
    assert.equal(placed.length, 2);
    assert.ok((placed[0]?.box.y2 ?? 0) < 0);
    assert.ok((placed[1]?.box.y1 ?? 0) > 0);
  });

  it('keeps names off branching lines', () => {
    const branch = [
      { x: 0, y: 0 },
      { x: 0, y: -60 },
      { x: 90, y: -60 },
    ];
    const blocks = lineBlocks(branch, 14);
    assert.ok(blocks.every((p) => p.x === 0));
    const taken = blocks.map((p) => ({ x1: p.x - 7, x2: p.x + 7, y1: p.y - 7, y2: p.y + 7 }));
    assert.ok((placeLabels([label(10)], taken, 12)[0]?.box.y1 ?? 0) > 0);
  });
});
