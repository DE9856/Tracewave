import * as assert from 'node:assert/strict';
import { pyBasicGraph } from '../../src/core/demo';
import { GraphIndex, inFolder } from '../../src/shared/graph-view';
import {
  changeMark,
  formatSeconds,
  heatLevel,
  ThreadColours,
  THREAD_COLOURS,
} from '../../src/shared/activity-view';
import type { CompareChange } from '../../src/shared/protocol';
import { edgeId, type MapEdge, type MapNode } from '../../src/shared/model';

const file = (id: string): MapNode => ({ id, kind: 'file', file: id, name: id });
const fn = (f: string, q: string): MapNode => ({
  id: `${f}::${q}`,
  kind: 'function',
  file: f,
  parent: f,
  name: q,
  range: [0, 1],
});
const call = (from: string, to: string, origin: MapEdge['origin'] = 'static'): MapEdge => ({
  id: edgeId(from, to),
  from,
  to,
  origin,
});

function sample(): GraphIndex {
  return new GraphIndex({
    nodes: [file('a.py'), fn('a.py', 'f'), fn('a.py', 'g'), file('b.py'), fn('b.py', 'h')],
    edges: [
      call('a.py::f', 'a.py::g'),
      call('a.py::f', 'b.py::h'),
      call('a.py::g', 'b.py::h', 'runtime'),
    ],
  });
}

describe('shared/graph-view', () => {
  it('collapsed: files only, cross-file edges merged with summed weight', () => {
    const view = sample().visible(new Set());
    assert.deepEqual(
      view.nodes.map((n) => [n.id, n.collapsed, n.childCount]),
      [
        ['a.py', true, 2],
        ['b.py', true, 1],
      ],
    );
    assert.deepEqual(view.edges, [
      { id: 'a.py->b.py', source: 'a.py', target: 'b.py', weight: 2, origin: 'static' },
    ]);
  });

  it('expanded: functions inside their file, edges re-routed to the collapsed file', () => {
    const view = sample().visible(new Set(['a.py']));
    assert.deepEqual(
      view.nodes.map((n) => n.id),
      ['a.py', 'a.py::f', 'a.py::g', 'b.py'],
    );
    assert.equal(view.nodes.find((n) => n.id === 'a.py::f')?.parent, 'a.py');
    const edges = Object.fromEntries(view.edges.map((e) => [e.id, e.origin]));
    assert.deepEqual(edges, {
      'a.py::f->a.py::g': 'static',
      'a.py::f->b.py': 'static',
      'a.py::g->b.py': 'runtime',
    });
  });

  it('drops edges that become self-loops when a file is collapsed', () => {
    const view = sample().visible(new Set(['b.py']));
    assert.ok(view.edges.every((e) => e.source !== e.target));
  });

  it('representative is the node itself when visible, else its file', () => {
    const index = sample();
    assert.equal(index.representative('a.py::f', new Set()), 'a.py');
    assert.equal(index.representative('a.py::f', new Set(['a.py'])), 'a.py::f');
    assert.equal(index.representative('nope', new Set()), undefined);
  });

  it('hides external nodes and their edges', () => {
    const index = new GraphIndex({
      nodes: [file('a.py'), fn('a.py', 'f'), { ...file('/usr/lib/os.py'), external: true }],
      edges: [call('a.py::f', '/usr/lib/os.py')],
    });
    const view = index.visible(new Set(['a.py']));
    assert.deepEqual(
      view.nodes.map((n) => n.id),
      ['a.py', 'a.py::f'],
    );
    assert.deepEqual(view.edges, []);
  });

  it('add and remove keep the child index consistent', () => {
    const index = sample();
    index.removeNode('a.py::g');
    index.addNode(fn('b.py', 'k'));
    assert.deepEqual(
      index.childrenOf('a.py').map((n) => n.id),
      ['a.py::f'],
    );
    assert.deepEqual(
      index.childrenOf('b.py').map((n) => n.id),
      ['b.py::h', 'b.py::k'],
    );
  });

  it('the py-basic demo graph is self-consistent', () => {
    const graph = pyBasicGraph();
    const ids = new Set(graph.nodes.map((n) => n.id));
    for (const node of graph.nodes) {
      if (node.parent !== undefined) assert.ok(ids.has(node.parent), node.id);
    }
    for (const edge of graph.edges) {
      assert.ok(ids.has(edge.from) && ids.has(edge.to), edge.id);
    }
    const view = new GraphIndex(graph).visible(new Set());
    assert.equal(view.nodes.length, 4);
  });
});

describe('shared/graph-view: filters', () => {
  const nested = (): GraphIndex =>
    new GraphIndex({
      nodes: [
        file('main.py'),
        fn('main.py', 'main'),
        file('pkg/a.py'),
        fn('pkg/a.py', 'f'),
        fn('pkg/a.py', 'g'),
        file('pkg/sub/b.py'),
        fn('pkg/sub/b.py', 'h'),
        file('tests/t.py'),
        fn('tests/t.py', 'test'),
      ],
      edges: [
        call('main.py::main', 'pkg/a.py::f'),
        call('pkg/a.py::f', 'pkg/sub/b.py::h'),
        call('tests/t.py::test', 'pkg/a.py::g'),
      ],
    });
  const all = (index: GraphIndex): Set<string> => new Set(index.files().map((f) => f.id));

  it('inFolder matches whole path segments; "" means the root', () => {
    assert.equal(inFolder('pkg/a.py', 'pkg'), true);
    assert.equal(inFolder('pkg/sub/b.py', 'pkg'), true);
    assert.equal(inFolder('pkgs/a.py', 'pkg'), false);
    assert.equal(inFolder('main.py', ''), true);
    assert.equal(inFolder('pkg/a.py', ''), false);
  });

  it('lists folders up to the given depth, root first', () => {
    assert.deepEqual(nested().folders(), ['', 'pkg', 'pkg/sub', 'tests']);
    assert.deepEqual(nested().folders(1), ['', 'pkg', 'tests']);
  });

  it('folder filter keeps that folder and drops edges leaving it', () => {
    const index = nested();
    const view = index.visible(all(index), { folder: 'pkg' });
    assert.deepEqual(
      view.nodes.map((n) => n.id),
      ['pkg/a.py', 'pkg/a.py::f', 'pkg/a.py::g', 'pkg/sub/b.py', 'pkg/sub/b.py::h'],
    );
    assert.deepEqual(
      view.edges.map((e) => e.id),
      [edgeId('pkg/a.py::f', 'pkg/sub/b.py::h')],
    );
  });

  it('"only what ran" keeps run nodes and their files, collapsed or expanded', () => {
    const index = nested();
    const ran = new Set(['main.py::main', 'pkg/a.py::f']);
    const expanded = index.visible(all(index), { only: ran });
    assert.deepEqual(
      expanded.nodes.map((n) => [n.id, n.childCount]),
      [
        ['main.py', 1],
        ['main.py::main', 0],
        ['pkg/a.py', 1],
        ['pkg/a.py::f', 0],
      ],
    );
    assert.deepEqual(
      expanded.edges.map((e) => e.id),
      [edgeId('main.py::main', 'pkg/a.py::f')],
    );
    const collapsed = index.visible(new Set(), { only: ran });
    assert.deepEqual(
      collapsed.nodes.map((n) => n.id),
      ['main.py', 'pkg/a.py'],
    );
    assert.equal(collapsed.edges.length, 1);
    // Both filters together.
    assert.deepEqual(
      index.visible(all(index), { only: ran, folder: 'pkg' }).nodes.map((n) => n.id),
      ['pkg/a.py', 'pkg/a.py::f'],
    );
  });
});

describe('shared/activity-view', () => {
  it('heat is 0 for nodes that never ran, 1 at the maximum, logarithmic between', () => {
    assert.equal(heatLevel(0, 100), 0);
    assert.equal(heatLevel(5, 0), 0);
    assert.equal(heatLevel(100, 100), 1);
    assert.equal(heatLevel(200, 100), 1);
    const ten = heatLevel(10, 10_000);
    assert.ok(ten > 0.2 && ten < 0.3, String(ten)); // linear would be 0.001
  });

  it('threads keep their colour in order of first appearance, wrapping around', () => {
    const colours = new ThreadColours();
    assert.equal(colours.of(7), 0);
    assert.equal(colours.of(3), 1);
    assert.equal(colours.of(7), 0);
    for (let t = 100; t < 100 + THREAD_COLOURS; t++) colours.of(t);
    assert.equal(colours.of(999), (2 + THREAD_COLOURS) % THREAD_COLOURS);
    colours.clear();
    assert.equal(colours.of(3), 0);
  });
});

describe('shared/activity-view: formatSeconds', () => {
  it('writes durations short, with sensible precision', () => {
    assert.equal(formatSeconds(0), '0ms');
    assert.equal(formatSeconds(0.0004), '0.4ms');
    assert.equal(formatSeconds(0.012), '12ms');
    assert.equal(formatSeconds(0.9996), '1.0s');
    assert.equal(formatSeconds(1.234), '1.2s');
    assert.equal(formatSeconds(12.4), '12s');
    assert.equal(formatSeconds(125), '2m05s');
  });
});

describe('shared/activity-view: changeMark', () => {
  const change = (kind: CompareChange['kind'], calls: [number, number], own: [number, number]) => ({
    node: 'a',
    kind,
    calls,
    errors: [0, 0] as [number, number],
    own,
  });
  it('labels each kind of change, with the ratio by time or by calls', () => {
    assert.deepEqual(changeMark(change('slower', [10, 10], [0.1, 0.31]), true), {
      text: '▲ 3.1×',
      tone: 'warn',
    });
    assert.equal(changeMark(change('slower', [2, 40], [0, 0]), false).text, '▲ 20×');
    assert.equal(changeMark(change('faster', [10, 5], [0, 0]), false).text, '▼ 2.0×');
    assert.equal(changeMark(change('failed', [1, 1], [0, 0]), false).tone, 'error');
    assert.equal(changeMark(change('gone', [1, 0], [0, 0]), false).text, '− not run');
  });
});
