import * as assert from 'node:assert/strict';
import { compareRuns, mergeGraphs, similarity, summarize } from '../../src/core/compare';
import { RunRecorder, type FrameExtras } from '../../src/core/recording';
import type { Graph, MapNode } from '../../src/shared/model';
import type { NodeCount } from '../../src/shared/protocol';

const file = (id: string): MapNode => ({ id, kind: 'file', file: id, name: id });
const fn = (f: string, name: string): MapNode => ({
  id: `${f}::${name}`,
  kind: 'function',
  file: f,
  name,
  parent: f,
  range: [0, 1],
});

function run(frames: { touched: NodeCount[]; extras?: FrameExtras; stack?: string[] }[]) {
  const r = new RunRecorder({ created: '', mode: 'live', label: 'x' }, 0);
  frames.forEach((f, i) =>
    r.add(i * 100, f.stack ? [{ thread: 1, frames: f.stack }] : [], f.touched, f.extras),
  );
  return r.finish(1000, { nodes: [], edges: [] }, []);
}

const c = (node: string, count: number): NodeCount => ({ node, count });

describe('core/compare', () => {
  it('by calls: new, gone, failed, fixed, more and fewer calls; unchanged left out', () => {
    const before = summarize(
      run([
        {
          touched: [c('a', 10), c('b', 10), c('gone', 1), c('same', 10), c('fix', 1)],
          extras: { errors: [c('fix', 1)] },
        },
      ]),
    );
    const after = summarize(
      run([
        {
          touched: [c('a', 30), c('b', 2), c('new', 1), c('same', 11), c('fix', 1), c('boom', 1)],
          extras: { errors: [c('boom', 1)] },
        },
      ]),
    );
    const changes = compareRuns(before, after);
    // Failures first, then new and gone, slower, faster, fixed last.
    assert.deepEqual(
      changes.map((x) => `${x.node}:${x.kind}`),
      ['boom:failed', 'new:new', 'gone:gone', 'a:slower', 'b:faster', 'fix:fixed'],
    );
    const kinds = Object.fromEntries(changes.map((x) => [x.node, x.kind]));
    assert.equal(kinds['boom'], 'failed', 'raised only after');
    assert.equal(kinds['new'], 'new');
    assert.equal(kinds['gone'], 'gone');
    assert.equal(kinds['a'], 'slower', 'by calls when untimed: 3× the calls');
    assert.equal(kinds['b'], 'faster');
    assert.equal(kinds['fix'], 'fixed');
    assert.equal(kinds['same'], undefined, '10 → 11 calls is within the ratio');
    assert.equal(changes[0]?.node, 'boom');
    assert.deepEqual(changes.find((x) => x.node === 'a')?.calls, [10, 30]);
  });

  it('by own time when both runs are timed; tiny times are noise', () => {
    const t = (node: string, own: number) => ({ node, total: own, own });
    const before = summarize(
      run([
        {
          touched: [c('slow', 5), c('quick', 5), c('tiny', 5)],
          extras: { time: [t('slow', 0.1), t('quick', 0.5), t('tiny', 0.0001)] },
        },
      ]),
    );
    const after = summarize(
      run([
        {
          touched: [c('slow', 5), c('quick', 5), c('tiny', 5)],
          extras: { time: [t('slow', 0.4), t('quick', 0.1), t('tiny', 0.0009)] },
        },
      ]),
    );
    const kinds = Object.fromEntries(compareRuns(before, after).map((x) => [x.node, x.kind]));
    assert.deepEqual(kinds, { slow: 'slower', quick: 'faster' });
  });

  it('a function seen only on a debug stack still counts as having run', () => {
    const before = summarize(run([{ touched: [], stack: ['a'] }]));
    const after = summarize(run([{ touched: [] }]));
    assert.deepEqual(
      compareRuns(before, after).map((x) => x.kind),
      ['gone'],
    );
  });

  it('merges maps: the later one plus what only the earlier had, with its file', () => {
    const before: Graph = {
      nodes: [file('a.py'), fn('a.py', 'f'), file('old.py'), fn('old.py', 'g')],
      edges: [{ id: 'e1', from: 'a.py::f', to: 'old.py::g', origin: 'static' }],
    };
    const after: Graph = { nodes: [file('a.py'), fn('a.py', 'f'), fn('a.py', 'h')], edges: [] };
    const merged = mergeGraphs(before, after);
    assert.deepEqual(merged.nodes.map((n) => n.id).sort(), [
      'a.py',
      'a.py::f',
      'a.py::h',
      'old.py',
      'old.py::g',
    ]);
    assert.deepEqual(
      merged.edges.map((e) => e.id),
      ['e1'],
    );
  });

  it('pairs renamed and moved functions: one change under the new name', () => {
    const at = (f: string, name: string, start: number, end: number): MapNode => ({
      ...fn(f, name),
      range: [start, end],
    });
    const beforeGraph: Graph = {
      nodes: [
        file('a.py'),
        file('b.py'),
        at('a.py', 'parse_line', 10, 20), // renamed: similar name
        at('a.py', 'old_helper', 30, 34), // renamed: same body length, same place
        at('a.py', 'money', 40, 45), // moved to b.py
        at('a.py', 'removed', 50, 60), // really gone
      ],
      edges: [],
    };
    const afterGraph: Graph = {
      nodes: [
        file('a.py'),
        file('b.py'),
        at('a.py', 'parse_row', 10, 20),
        at('a.py', 'tidy', 31, 35),
        at('b.py', 'money', 2, 7),
        at('b.py', 'brand_new', 10, 30),
      ],
      edges: [],
    };
    const before = summarize(
      run([
        {
          touched: [
            c('a.py::parse_line', 5),
            c('a.py::old_helper', 5),
            c('a.py::money', 5),
            c('a.py::removed', 1),
          ],
        },
      ]),
    );
    const after = summarize(
      run([
        {
          touched: [
            c('a.py::parse_row', 5),
            c('a.py::tidy', 20),
            c('b.py::money', 5),
            c('b.py::brand_new', 1),
          ],
        },
      ]),
    );
    const changes = compareRuns(before, after, { before: beforeGraph, after: afterGraph });
    const summary = Object.fromEntries(changes.map((x) => [x.node, `${x.kind}<${x.was ?? ''}`]));
    assert.deepEqual(summary, {
      'b.py::brand_new': 'new<',
      'a.py::removed': 'gone<',
      'a.py::tidy': 'slower<a.py::old_helper', // 5 → 20 calls, under its new name
      'a.py::parse_row': 'renamed<a.py::parse_line',
      'b.py::money': 'renamed<a.py::money',
    });
    // The merged map leaves out the old names of paired functions, not the really gone one.
    const skip = new Set(changes.flatMap((x) => (x.was ? [x.was] : [])));
    const ids = mergeGraphs(beforeGraph, afterGraph, skip).nodes.map((n) => n.id);
    assert.ok(ids.includes('a.py::removed'));
    assert.ok(!ids.includes('a.py::parse_line') && !ids.includes('a.py::money'));
  });

  it('similarity: 1 − edit distance / longer length', () => {
    assert.equal(similarity('abc', 'abc'), 1);
    assert.equal(similarity('parse_line', 'parse_row'), 0.6);
    assert.equal(similarity('', ''), 1);
    assert.equal(similarity('abc', 'xyz'), 0);
  });
});
