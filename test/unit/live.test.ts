import * as assert from 'node:assert/strict';
import { LiveSession, isTracerHello, type TracerCode } from '../../src/core/live-session';
import { LineTooLongError, NdjsonSplitter } from '../../src/core/ndjson';
import { Resolver } from '../../src/core/resolver';
import type { MapNode } from '../../src/shared/model';

describe('core/ndjson', () => {
  it('splits across chunks, accepts CRLF and skips blank or bad lines', () => {
    const s = new NdjsonSplitter();
    assert.deepEqual(s.push('{"a":1}\r\n{"b"'), [{ a: 1 }]);
    assert.deepEqual(s.push(':2}\n\nnot json\n{"c":3}\n'), [{ b: 2 }, { c: 3 }]);
  });
  it('refuses over-long lines, even before their newline arrives', () => {
    assert.throws(() => new NdjsonSplitter(10).push('{"x":"0123456789"}\n'), LineTooLongError);
    assert.throws(() => new NdjsonSplitter(10).push('{"x":"0123456789'), LineTooLongError);
  });
});

describe('core/resolver: resolveCode', () => {
  const fn = (id: string, name: string, range: [number, number]): MapNode => ({
    id,
    kind: 'function',
    file: 'app.py',
    name,
    range,
    parent: 'app.py',
  });
  const resolver = new Resolver([
    { id: 'app.py', kind: 'file', file: 'app.py', name: 'app.py' },
    fn('app.py::Cart.total', 'Cart.total', [4, 8]),
    fn('app.py::main', 'main', [12, 20]),
    fn('app.py::main.helper', 'main.helper', [14, 15]),
  ]);
  it('maps <module> to the file node', () => {
    assert.equal(resolver.resolveCode('app.py', 0, '<module>'), 'app.py');
  });
  it('matches by name when the first line is a decorator above the def', () => {
    assert.equal(resolver.resolveCode('app.py', 2, 'Cart.total'), 'app.py::Cart.total');
  });
  it('matches nested functions by their short name', () => {
    assert.equal(resolver.resolveCode('app.py', 14, 'main.<locals>.helper'), 'app.py::main.helper');
  });
  it('puts lambdas and comprehensions in the function around them', () => {
    assert.equal(resolver.resolveCode('app.py', 17, 'main.<locals>.<lambda>'), 'app.py::main');
    assert.equal(resolver.resolveCode('app.py', 6, '<listcomp>'), 'app.py::Cart.total');
  });
  it('falls back to the line when the name is unknown (3.9/3.10 report only co_name)', () => {
    assert.equal(resolver.resolveCode('app.py', 13, 'renamed'), 'app.py::main');
    assert.equal(resolver.resolveCode('other.py', 1, 'f'), undefined);
  });
});

describe('core/live-session', () => {
  const codes: Record<number, string> = { 1: 'n:module', 2: 'n:main', 3: 'n:total', 4: 'n:total' };
  const resolve = (code: TracerCode) => codes[code.id];
  const announce = (s: LiveSession): void => {
    s.handle({ k: 'hello', v: 1, token: 't', py: '3.12.0', impl: 'monitoring', pid: 9 });
    for (const id of [1, 2, 3, 4]) {
      s.handle({ k: 'code', id, file: '/w/app.py', name: `c${id}`, line: id * 10 });
    }
    s.handle({ k: 'thread', id: 777, name: 'worker' });
    s.handle({ k: 'thread', id: 555, name: 'MainThread' });
  };

  it('turns a batch into top-first stacks, main thread first, with touched counts and line', () => {
    const s = new LiveSession(resolve);
    announce(s);
    assert.equal(s.hello?.impl, 'monitoring');
    const update = s.handle({
      k: 'batch',
      t: 0.5,
      ev: [],
      dropped: 0,
      stacks: { '777': [2, 3], '555': [1, 2, 3, 4] },
      lines: { '777': [3, 41], '555': [4, 42] },
      counts: { '3': 2, '4': 5, '99': 1 },
    });
    assert.deepEqual(update?.stacks, [
      // 3 and 4 resolve to the same node: collapsed into one frame
      { thread: 1, name: 'MainThread', frames: ['n:total', 'n:main', 'n:module'] },
      { thread: 2, name: 'worker', frames: ['n:total', 'n:main'] },
    ]);
    assert.deepEqual(update?.touched, [{ node: 'n:total', count: 7 }]);
    assert.deepEqual(update?.line, { file: '/w/app.py', line: 41 });
  });

  it('records the exit code and clears the stacks on bye', () => {
    const s = new LiveSession(resolve);
    announce(s);
    assert.deepEqual(s.handle({ k: 'bye', exit: 3 }), { stacks: [], touched: [] });
    assert.equal(s.exitCode, 3);
    assert.ok(s.done);
  });

  it('resolves each code once until invalidated', () => {
    let calls = 0;
    const s = new LiveSession(() => {
      calls++;
      return 'n';
    });
    s.handle({ k: 'code', id: 1, file: '/w/a.py', name: 'f', line: 1 });
    const batch = { k: 'batch', stacks: { '1': [1] }, counts: { '1': 1 }, lines: {} };
    s.handle(batch);
    s.handle(batch);
    assert.equal(calls, 1);
    s.invalidate();
    s.handle(batch);
    assert.equal(calls, 2);
  });

  it('validates hello messages', () => {
    assert.ok(
      isTracerHello({ k: 'hello', v: 1, token: 'x', py: '3.9', impl: 'setprofile', pid: 1 }),
    );
    assert.ok(!isTracerHello({ k: 'hello', v: 1, py: '3.9', impl: 'setprofile', pid: 1 }));
  });
});
