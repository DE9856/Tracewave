import * as assert from 'node:assert/strict';
import { DemoWalker, createRng, pyBasicGraph, syntheticGraph } from '../../src/core/demo';

describe('core/demo', () => {
  it('createRng is deterministic and in [0, 1)', () => {
    const a = createRng(42);
    const b = createRng(42);
    for (let i = 0; i < 100; i++) {
      const x = a();
      assert.equal(x, b());
      assert.ok(x >= 0 && x < 1);
    }
  });

  it('syntheticGraph has the requested size and only valid edges', () => {
    const graph = syntheticGraph({ files: 10, functionsPerFile: 5, callsPerFunction: 2, seed: 3 });
    assert.equal(graph.nodes.length, 60);
    const ids = new Set(graph.nodes.map((n) => n.id));
    assert.ok(graph.edges.length > 0);
    for (const e of graph.edges) {
      assert.ok(ids.has(e.from) && ids.has(e.to));
      assert.notEqual(e.from, e.to);
    }
  });

  it('DemoWalker produces stacks that follow call edges, starting from a root', () => {
    const graph = pyBasicGraph();
    const calls = new Set(graph.edges.map((e) => `${e.from}->${e.to}`));
    const walker = new DemoWalker(graph, { seed: 1 });
    let sawDeepStack = false;
    for (let i = 0; i < 300; i++) {
      const { stacks, touched } = walker.tick();
      const frames = stacks[0]?.frames ?? [];
      if (frames.length > 0) assert.equal(frames[frames.length - 1], 'main.py::main');
      for (let f = 0; f + 1 < frames.length; f++) {
        assert.ok(calls.has(`${frames[f + 1]}->${frames[f]}`), `bad step ${frames.join(' <- ')}`);
      }
      if (frames.length >= 3) sawDeepStack = true;
      for (const t of touched) assert.ok(t.count >= 1);
    }
    assert.ok(sawDeepStack, 'walker never went deeper than two frames');
  });
});
