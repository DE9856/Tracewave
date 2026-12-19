import * as assert from 'node:assert/strict';
import { pyBasicGraph } from '../../src/core/demo';
import { GraphIndex } from '../../src/shared/graph-view';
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
