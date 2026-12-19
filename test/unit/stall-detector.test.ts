import * as assert from 'node:assert/strict';
import type { NodeCount, ThreadStack } from '../../src/shared/protocol';
import { StallDetector } from '../../src/shared/stall-detector';

const stack = (thread: number, frames: string[], entered?: NodeCount[]): ThreadStack =>
  entered === undefined ? { thread, frames } : { thread, frames, entered };
const calls = (...nodes: string[]): NodeCount[] => nodes.map((node) => ({ node, count: 1 }));

describe('shared/stall-detector', () => {
  it('stuck: the stack stays the same and nothing is called', () => {
    const d = new StallDetector();
    d.update([stack(1, ['spin', 'main'], [])], 0);
    assert.deepEqual(d.stalls(2999, 3000), []);
    assert.deepEqual(d.stalls(3500, 3000), [{ kind: 'stuck', thread: 1, node: 'spin', ms: 3500 }]);
  });

  it('a changed stack, or calls by the thread, restart the clock', () => {
    const d = new StallDetector();
    d.update([stack(1, ['spin', 'main'], [])], 0);
    d.update([stack(1, ['other', 'main'], [])], 2000);
    assert.deepEqual(d.stalls(4000, 3000), []);
    d.update([stack(1, ['other', 'main'], calls('helper'))], 4500);
    assert.deepEqual(d.stalls(7000, 3000), []);
    assert.equal(d.stalls(7600, 3000).length, 1);
  });

  it('a busy thread does not hide a stuck one when calls are counted per thread', () => {
    const d = new StallDetector();
    for (let t = 0; t <= 4000; t += 500) {
      d.update([stack(1, ['wait', 'main'], []), stack(2, ['work'], calls('step'))], t, true);
    }
    assert.deepEqual(
      d.stalls(4000, 3000).map((s) => [s.kind, s.thread, s.node]),
      [['stuck', 1, 'wait']],
    );
  });

  it('without per-thread counts, any call counts as progress (older recordings, demo)', () => {
    const d = new StallDetector();
    d.update([stack(1, ['wait', 'main'])], 0);
    d.update([stack(1, ['wait', 'main'])], 2500, true);
    assert.deepEqual(d.stalls(4000, 3000), []);
  });

  it('looping: one function stays on the stack, calling only what it called before', () => {
    const d = new StallDetector();
    // spin() calls a() and b() over and over; the sampled top alternates.
    for (let t = 0; t <= 12_000; t += 500) {
      const top = (t / 500) % 2 === 0 ? 'a' : 'b';
      d.update([stack(1, [top, 'spin', 'main'], calls(top))], t);
    }
    assert.deepEqual(d.stalls(9000, 3000, 10_000), [], 'too early');
    const [loop] = d.stalls(12_000, 3000, 10_000);
    assert.equal(loop?.kind, 'loop');
    assert.equal(loop?.node, 'spin', 'flags the function the loop is in, not main or a helper');
    assert.ok((loop?.ms ?? 0) >= 10_000);
  });

  it('not looping while new functions keep running, or with the check off', () => {
    const d = new StallDetector();
    for (let t = 0; t <= 12_000; t += 500) {
      const fresh = `step${t}`;
      d.update([stack(1, [fresh, 'run', 'main'], calls(fresh))], t);
    }
    assert.deepEqual(d.stalls(12_000, 3000, 10_000), []);
    const e = new StallDetector();
    e.update([stack(1, ['a', 'spin'], calls('a'))], 0);
    e.update([stack(1, ['a', 'spin'], calls('a'))], 20_000);
    assert.deepEqual(e.stalls(20_000, 3000, 0), []);
  });

  it('forgets finished threads; restart() clears the clocks; longest first', () => {
    const d = new StallDetector();
    d.update([stack(1, ['a'], []), stack(2, ['b'], [])], 0);
    d.update([stack(1, ['a'], []), stack(2, ['c'], [])], 1000);
    assert.deepEqual(
      d.stalls(5000, 3000).map((s) => s.node),
      ['a', 'c'],
    );
    d.restart(5000);
    assert.deepEqual(d.stalls(6000, 3000), []);
    d.update([stack(2, ['c'], [])], 6000);
    d.update([], 7000);
    assert.deepEqual(d.stalls(20_000, 3000), []);
  });

  it('reports the running line when the stall is in the top frame', () => {
    const d = new StallDetector();
    d.update([{ thread: 1, frames: ['spin', 'main'], line: 41, entered: [] }], 0);
    d.update([{ thread: 1, frames: ['spin', 'main'], line: 43, entered: [] }], 1000);
    const [stuck] = d.stalls(4000, 3000);
    assert.equal(stuck?.node, 'spin');
    assert.equal(stuck?.line, 43, 'the latest line, and a moving line is still stuck');
    // A loop in a lower frame: that frame's line isn't known.
    const l = new StallDetector();
    l.update([{ thread: 1, frames: ['step', 'loop'], line: 5, entered: [] }], 0);
    for (let t = 100; t <= 11_000; t += 100) {
      l.update(
        [
          {
            thread: 1,
            frames: t % 200 ? ['loop'] : ['step', 'loop'],
            line: 5,
            entered: [{ node: 'step', count: 1 }],
          },
        ],
        t,
      );
    }
    const [loop] = l.stalls(11_000, 0, 10_000);
    assert.equal(loop?.kind, 'loop');
    assert.equal(loop?.node, 'loop');
    assert.equal(loop?.line, undefined, 'the top frame is step, not the loop');
  });
});
