import * as assert from 'node:assert/strict';
import { pyBasicGraph } from '../../../src/core/demo';
import type { Graph } from '../../../src/shared/model';
import { activate } from '../helpers';

// Workspace: test/fixtures/py-basic. Extensions are disabled in tests, so no language server
// answers for .py files: the map must come from the built-in Python mapper. Needs Python 3.9+.
describe('static map without a Python language server (py-basic)', function () {
  this.timeout(120_000);

  const summary = (graph: Graph) => ({
    nodes: graph.nodes.map((n) => `${n.id}${n.range ? ` [${n.range.join(',')}]` : ''}`).sort(),
    edges: graph.edges.map((e) => e.id).sort(),
  });

  it('maps every function and call with the built-in mapper, like the hand-written graph', async () => {
    const api = await activate();
    await api.refresh(); // ignore what earlier runs cached in the test profile
    const graph = await api.staticGraph();
    assert.deepEqual(summary(graph), summary(pyBasicGraph()));
  });
});
