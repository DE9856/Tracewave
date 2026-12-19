import * as assert from 'node:assert/strict';
import { pyBasicGraph, syntheticGraph } from '../../src/core/demo';
import { GraphIndex } from '../../src/shared/graph-view';
import {
  chipLabel,
  layoutBoard,
  layoutModules,
  METRICS,
  type Placed,
  type Point,
} from '../../src/shared/module-layout';

const measure = (text: string): number => text.length * 7;

function overlaps(a: Placed, b: Placed): boolean {
  return Math.abs(a.x - b.x) * 2 < a.w + b.w && Math.abs(a.y - b.y) * 2 < a.h + b.h;
}

/** Whether the axis-aligned segment p→q passes through the inside of `r` (touching is fine). */
function crosses(p: Point, q: Point, r: Placed): boolean {
  const x1 = r.x - r.w / 2 + 0.5;
  const x2 = r.x + r.w / 2 - 0.5;
  const y1 = r.y - r.h / 2 + 0.5;
  const y2 = r.y + r.h / 2 - 0.5;
  return (
    Math.max(p.x, q.x) > x1 &&
    Math.min(p.x, q.x) < x2 &&
    Math.max(p.y, q.y) > y1 &&
    Math.min(p.y, q.y) < y2
  );
}

describe('shared/module-layout', () => {
  it('lays py-basic out left to right with chips stacked inside their modules', () => {
    const index = new GraphIndex(pyBasicGraph());
    const expanded = new Set(index.files().map((f) => f.id));
    const view = index.visible(expanded);
    const placed = layoutModules(view, measure);
    for (const n of view.nodes) assert.ok(placed.has(n.id), `${n.id} not placed`);

    const main = placed.get('main.py') as Placed;
    const report = placed.get('shop/report.py') as Placed;
    assert.ok(main.x < report.x, 'main.py calls report.py, so it sits to its left');

    const modules = view.nodes
      .filter((n) => n.parent === undefined)
      .map((n) => placed.get(n.id) as Placed);
    for (let i = 0; i < modules.length; i++) {
      for (let j = i + 1; j < modules.length; j++) {
        assert.ok(
          !overlaps(modules[i] as Placed, modules[j] as Placed),
          `modules ${i} and ${j} overlap`,
        );
      }
    }

    // Chips: inside their module, below the header, in order, one row apart, all the same width.
    const kids = view.nodes
      .filter((n) => n.parent === 'shop/report.py')
      .map((n) => placed.get(n.id) as Placed);
    assert.equal(kids.length, 5);
    const top = report.y - report.h / 2;
    assert.equal(
      (kids[0] as Placed).y - METRICS.chipHeight / 2,
      top + METRICS.header + METRICS.pad,
    );
    for (let i = 1; i < kids.length; i++) {
      assert.equal((kids[i] as Placed).y - (kids[i - 1] as Placed).y, METRICS.row);
      assert.equal((kids[i] as Placed).w, (kids[0] as Placed).w);
    }
    const last = kids[kids.length - 1] as Placed;
    assert.ok(last.y + last.h / 2 + METRICS.pad <= report.y + report.h / 2 + 0.001);
  });

  it('collapsed files are single nodes; unconnected ones are packed in a grid, not a column', () => {
    const graph = syntheticGraph({ files: 60, functionsPerFile: 3, callsPerFunction: 0 });
    const index = new GraphIndex(graph);
    const view = index.visible(new Set());
    const placed = layoutModules(view, measure);
    assert.equal(placed.size, 60);
    const xs = new Set([...placed.values()].map((p) => Math.round(p.x)));
    assert.ok(xs.size > 3, 'all files in one column');
    const boxes = [...placed.values()];
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++)
        assert.ok(!overlaps(boxes[i] as Placed, boxes[j] as Placed));
    }
  });

  it('packs a big, densely connected map in a grid instead of one long chain', () => {
    const graph = syntheticGraph({
      files: 120,
      functionsPerFile: 5,
      callsPerFunction: 1.2,
      seed: 3,
    });
    const view = new GraphIndex(graph).visible(new Set());
    const placed = [...layoutModules(view, measure).values()];
    const xs = placed.map((p) => p.x);
    const ys = placed.map((p) => p.y);
    const width = Math.max(...xs) - Math.min(...xs);
    const height = Math.max(...ys) - Math.min(...ys);
    assert.ok(width < height * 4, `too wide: ${Math.round(width)} × ${Math.round(height)}`);
  });

  it('marks chips by kind', () => {
    assert.equal(chipLabel('total'), 'ƒ total');
    assert.equal(chipLabel('Formatter.row'), '◆ Formatter.row');
    assert.equal(chipLabel('Formatter.__init__'), '+ Formatter.__init__');
  });

  for (const [name, graph] of [
    ['py-basic', pyBasicGraph()],
    [
      '20 files with calls',
      syntheticGraph({ files: 20, functionsPerFile: 4, callsPerFunction: 2 }),
    ],
  ] as const) {
    it(`routes calls between modules around other modules, at right angles (${name})`, () => {
      const index = new GraphIndex(graph);
      const view = index.visible(new Set(index.files().map((f) => f.id)));
      const { placed, routes } = layoutBoard(view, measure);
      const parentOf = new Map(view.nodes.map((n) => [n.id, n.parent ?? n.id]));
      const modules = view.nodes.filter((n) => n.parent === undefined);
      let between = 0;
      for (const e of view.edges) {
        const from = parentOf.get(e.source);
        const to = parentOf.get(e.target);
        if (from === to) {
          assert.equal(routes.has(e.id), false, 'calls inside a module are not routed');
          continue;
        }
        between++;
        const points = routes.get(e.id);
        assert.ok(points, `no route for ${e.id}`);
        const start = placed.get(e.source) as Placed;
        const end = placed.get(e.target) as Placed;
        const path: Point[] = [start, ...points, end];
        // Out of the caller and into the callee sideways, every corner a right angle.
        assert.equal(points[0]?.y, start.y, `${e.id} leaves its chip sideways`);
        assert.equal(points[points.length - 1]?.y, end.y, `${e.id} enters its chip sideways`);
        for (let i = 1; i < path.length; i++) {
          const p = path[i - 1] as Point;
          const q = path[i] as Point;
          assert.ok(
            Math.abs(p.x - q.x) < 0.01 || Math.abs(p.y - q.y) < 0.01,
            `${e.id}: slanted segment ${i}`,
          );
          for (const m of modules) {
            const own = (i === 1 && m.id === from) || (i === path.length - 1 && m.id === to);
            if (own) continue;
            assert.ok(
              !crosses(p, q, placed.get(m.id) as Placed),
              `${e.id}: segment ${i} crosses ${m.id}`,
            );
          }
        }
      }
      assert.ok(between > 0);
    });
  }

  it('links sharing a gap get separate lanes', () => {
    const graph = syntheticGraph({ files: 20, functionsPerFile: 4, callsPerFunction: 2 });
    const index = new GraphIndex(graph);
    const view = index.visible(new Set(index.files().map((f) => f.id)));
    const { routes } = layoutBoard(view, measure);
    const parentOf = new Map(view.nodes.map((n) => [n.id, n.parent ?? n.id]));
    // The first vertical lane of each link, by link: different links → different x where they share a gap.
    const laneOf = new Map<string, number>();
    for (const e of view.edges) {
      const p = routes.get(e.id)?.[0];
      if (p)
        laneOf.set(`${parentOf.get(e.source)}>${parentOf.get(e.target)}`, Math.round(p.x * 100));
    }
    const lanes = new Set(laneOf.values());
    assert.ok(lanes.size > 1, 'more than one lane');
  });
});
