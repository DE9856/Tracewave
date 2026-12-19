import * as assert from 'node:assert/strict';
import { PROTOCOL_VERSION, isExtToWebview, isWebviewToExt } from '../../src/shared/protocol';

const node = {
  id: 'a.py::f',
  kind: 'function',
  file: 'a.py',
  name: 'f',
  parent: 'a.py',
  range: [1, 2],
};
const edge = { id: 'x->y', from: 'x', to: 'y', origin: 'static' };

describe('shared/protocol guards', () => {
  it('accepts valid webview → extension messages', () => {
    for (const ok of [
      { type: 'ready', protocol: PROTOCOL_VERSION },
      { type: 'open', node: 'a.py::f' },
      { type: 'expand', file: 'a.py' },
      { type: 'collapse', file: 'a.py' },
      { type: 'perf', fps: 60 },
      { type: 'log', level: 'warn', msg: 'hi' },
    ]) {
      assert.ok(isWebviewToExt(ok), JSON.stringify(ok));
    }
  });

  it('rejects malformed webview → extension messages', () => {
    for (const bad of [
      null,
      'ready',
      [],
      { type: 'ready' },
      { type: 'open' },
      { type: 'expand', file: 3 },
      { type: 'perf', fps: '60' },
      { type: 'log', level: 'loud', msg: 'x' },
      { type: 'log', level: 'info' },
      { type: 'nope' },
    ]) {
      assert.equal(isWebviewToExt(bad), false, JSON.stringify(bad));
    }
  });

  it('accepts valid extension → webview messages', () => {
    for (const ok of [
      { type: 'init', protocol: 1, settings: {} },
      { type: 'graph/reset', nodes: [node], edges: [edge], expanded: ['a.py'] },
      { type: 'graph/patch', addNodes: [node], removeEdges: ['x->y'] },
      { type: 'graph/patch' },
      { type: 'run/state', mode: 'demo', label: 'Demo' },
      { type: 'activity', t: 1, stacks: [{ thread: 1, frames: ['a', 'b'] }], touched: [] },
      {
        type: 'activity',
        t: 1,
        stacks: [],
        touched: [],
        errors: [{ node: 'a', count: 1 }],
        exceptions: [{ node: 'a', type: 'ValueError', message: 'bad' }],
      },
      { type: 'heat/reset', counts: [], exceptions: [{ node: 'a', type: 'E', message: '' }] },
      { type: 'reveal', node: 'a.py::f' },
    ]) {
      assert.ok(isExtToWebview(ok), JSON.stringify(ok));
    }
  });

  it('rejects malformed extension → webview messages', () => {
    for (const bad of [
      { type: 'init', protocol: 1 },
      { type: 'ready', protocol: 1 },
      { type: 'graph/reset', nodes: [{ ...node, kind: 'class' }], edges: [], expanded: [] },
      { type: 'graph/reset', nodes: [{ ...node, range: [1] }], edges: [], expanded: [] },
      { type: 'graph/reset', nodes: [], edges: [{ ...edge, origin: 'guess' }], expanded: [] },
      { type: 'graph/patch', addEdges: 'x' },
      { type: 'run/state', mode: 'running' },
      { type: 'activity', t: 1, stacks: [{ thread: '1', frames: [] }], touched: [] },
      { type: 'activity', t: 1, stacks: [], touched: [{ node: 'a' }] },
      { type: 'activity', t: 1, stacks: [], touched: [], exceptions: [{ node: 'a', type: 'E' }] },
    ]) {
      assert.equal(isExtToWebview(bad), false, JSON.stringify(bad));
    }
  });
});
