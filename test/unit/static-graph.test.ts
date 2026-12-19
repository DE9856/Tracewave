import * as assert from 'node:assert/strict';
import { isIncluded, matchesGlob } from '../../src/core/glob';
import { diffGraphs, isEmptyPatch } from '../../src/core/graph-diff';
import { runPool } from '../../src/core/pool';
import { Resolver } from '../../src/core/resolver';
import { buildGraph, parseStaticMapOutput, type FileRecord } from '../../src/core/static-graph';
import type { MapNode } from '../../src/shared/model';

describe('core/glob', () => {
  it('matches ** across folders, including none', () => {
    assert.ok(matchesGlob('a.py', '**/*.py'));
    assert.ok(matchesGlob('src/pkg/a.py', '**/*.py'));
    assert.ok(!matchesGlob('src/a.pyc', '**/*.py'));
  });
  it('supports brace alternatives and single-segment *', () => {
    const include = '**/*.{py,ts,tsx}';
    assert.ok(matchesGlob('x/y.tsx', include));
    assert.ok(!matchesGlob('x/y.js', include));
    assert.ok(matchesGlob('src/a.ts', 'src/*.ts'));
    assert.ok(!matchesGlob('src/sub/a.ts', 'src/*.ts'));
  });
  it('excludes folders anywhere in the path', () => {
    const exclude = ['**/node_modules/**', '**/.venv/**'];
    assert.ok(!isIncluded('node_modules/x/index.js', '**/*.js', exclude));
    assert.ok(!isIncluded('app/.venv/lib/os.py', '**/*.py', exclude));
    assert.ok(isIncluded('app/main.py', '**/*.py', exclude));
  });
  it('escapes regex characters in literal parts', () => {
    assert.ok(matchesGlob('a+b.py', 'a+b.py'));
    assert.ok(!matchesGlob('aab.py', 'a+b.py'));
  });
});

describe('core/resolver', () => {
  const nodes: MapNode[] = [
    { id: 'a.py', kind: 'file', file: 'a.py', name: 'a.py' },
    {
      id: 'a.py::outer',
      kind: 'function',
      file: 'a.py',
      name: 'outer',
      range: [0, 10],
      parent: 'a.py',
    },
    {
      id: 'a.py::outer.inner',
      kind: 'function',
      file: 'a.py',
      name: 'outer.inner',
      range: [3, 5],
      parent: 'a.py',
    },
  ];
  const resolver = new Resolver(nodes);
  it('returns the innermost function containing the line', () => {
    assert.equal(resolver.functionAt('a.py', 4), 'a.py::outer.inner');
    assert.equal(resolver.functionAt('a.py', 8), 'a.py::outer');
  });
  it('falls back to the file node, then undefined', () => {
    assert.equal(resolver.resolve('a.py', 20), 'a.py');
    assert.equal(resolver.resolve('b.py', 1), undefined);
  });
});

describe('core/static-graph', () => {
  const records: FileRecord[] = [
    {
      path: 'main.py',
      functions: [{ qualname: 'main', range: [2, 6] }],
      calls: [
        { from: 'main', toPath: 'shop.py', toLine: 1, toName: 'Cart', count: 1 }, // class → __init__
        { from: 'main', toPath: 'shop.py', toLine: 5, toName: 'Cart.total', count: 2 },
        { from: 'main', toPath: 'shop.py', toLine: 5, toName: 'Cart.total', count: 1 },
        { from: 'main', toPath: 'main.py', toLine: 2, toName: 'main', count: 1 }, // recursion
        { from: 'main', toPath: 'gone.py', toLine: 0, toName: 'x', count: 1 }, // unmapped
      ],
    },
    {
      path: 'shop.py',
      functions: [
        { qualname: 'Cart.__init__', range: [2, 3] },
        { qualname: 'Cart.total', range: [5, 7] },
        { qualname: 'Cart.total', range: [9, 10] },
      ],
      calls: [],
    },
    { path: 'empty.py', functions: [], calls: [] },
  ];

  it('builds file and function nodes, skipping files without functions', () => {
    const graph = buildGraph(records);
    assert.deepEqual(
      graph.nodes.map((n) => n.id),
      [
        'main.py',
        'main.py::main',
        'shop.py',
        'shop.py::Cart.__init__',
        'shop.py::Cart.total',
        'shop.py::Cart.total@10',
      ],
    );
    assert.equal(graph.nodes.find((n) => n.id === 'shop.py::Cart.total')?.parent, 'shop.py');
  });

  it('resolves calls by line, maps classes to constructors, merges weights, drops self-calls', () => {
    const graph = buildGraph(records);
    const edges = Object.fromEntries(graph.edges.map((e) => [e.id, e.weight]));
    assert.deepEqual(edges, {
      'main.py::main->shop.py::Cart.__init__': 1,
      'main.py::main->shop.py::Cart.total': 3,
    });
  });
});

describe('core/static-graph: stale caller records', () => {
  it('resolves by name when the callee file changed after the caller was mapped', () => {
    // main.py was mapped when helper started on line 0; helper.py later gained a function above.
    const graph = buildGraph([
      {
        path: 'main.py',
        functions: [{ qualname: 'main', range: [0, 3] }],
        calls: [{ from: 'main', toPath: 'helper.py', toLine: 0, toName: 'helper', count: 1 }],
      },
      {
        path: 'helper.py',
        functions: [
          { qualname: 'added', range: [0, 2] },
          { qualname: 'helper', range: [4, 6] },
        ],
        calls: [],
      },
    ]);
    assert.deepEqual(
      graph.edges.map((e) => e.id),
      ['main.py::main->helper.py::helper'],
    );
  });

  it('uses the line to choose between functions with the same short name', () => {
    const graph = buildGraph([
      {
        path: 'a.py',
        functions: [{ qualname: 'f', range: [0, 1] }],
        calls: [{ from: 'f', toPath: 'b.py', toLine: 5, toName: 'run', count: 1 }],
      },
      {
        path: 'b.py',
        functions: [
          { qualname: 'A.run', range: [1, 2] },
          { qualname: 'B.run', range: [5, 6] },
        ],
        calls: [],
      },
    ]);
    assert.deepEqual(
      graph.edges.map((e) => e.id),
      ['a.py::f->b.py::B.run'],
    );
  });
});

describe('core/static-graph: parseStaticMapOutput', () => {
  it('keeps valid records and errors, drops malformed entries', () => {
    const { records, errors } = parseStaticMapOutput({
      files: [
        {
          path: 'a.py',
          functions: [
            { qualname: 'f', range: [0, 2] },
            { qualname: 'bad', range: ['x', 1] },
          ],
          calls: [
            { from: 'f', toPath: 'b.py', toLine: 3, toName: 'g', count: 2 },
            { from: 'f', toPath: 'b.py' },
          ],
        },
        { functions: [] },
      ],
      errors: [{ path: 'c.py', error: 'SyntaxError: x' }],
    });
    assert.deepEqual(records, [
      {
        path: 'a.py',
        functions: [{ qualname: 'f', range: [0, 2] }],
        calls: [{ from: 'f', toPath: 'b.py', toLine: 3, toName: 'g', count: 2 }],
      },
    ]);
    assert.deepEqual(errors, ['c.py: SyntaxError: x']);
    assert.deepEqual(parseStaticMapOutput('nope').records, []);
  });
});

describe('core/graph-diff', () => {
  const a = buildGraph([
    {
      path: 'a.py',
      functions: [
        { qualname: 'f', range: [0, 2] },
        { qualname: 'g', range: [4, 5] },
      ],
      calls: [{ from: 'f', toPath: 'a.py', toLine: 4, toName: 'g', count: 1 }],
    },
  ]);
  it('is empty for identical graphs', () => {
    assert.ok(isEmptyPatch(diffGraphs(a, a)));
  });
  it('reports removed, added and changed elements', () => {
    const b = buildGraph([
      {
        path: 'a.py',
        functions: [
          { qualname: 'f', range: [0, 3] },
          { qualname: 'h', range: [6, 7] },
        ],
        calls: [{ from: 'f', toPath: 'a.py', toLine: 6, toName: 'h', count: 1 }],
      },
    ]);
    const patch = diffGraphs(a, b);
    assert.deepEqual(patch.removeNodes, ['a.py::g']);
    assert.deepEqual(
      patch.addNodes?.map((n) => n.id),
      ['a.py::f', 'a.py::h'],
    ); // f's range changed
    assert.deepEqual(patch.removeEdges, ['a.py::f->a.py::g']);
    assert.deepEqual(
      patch.addEdges?.map((e) => e.id),
      ['a.py::f->a.py::h'],
    );
  });
});

describe('core/pool', () => {
  it('runs every item with at most `limit` in flight', async () => {
    let inFlight = 0;
    let peak = 0;
    const done: number[] = [];
    await runPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      done.push(n);
      inFlight--;
    });
    assert.equal(done.length, 7);
    assert.ok(peak <= 3);
  });
  it('stops starting new work once cancelled', async () => {
    const token = { isCancellationRequested: false };
    let started = 0;
    await runPool(
      [1, 2, 3, 4, 5],
      1,
      async () => {
        started++;
        token.isCancellationRequested = true;
      },
      token,
    );
    assert.equal(started, 1);
  });
});
