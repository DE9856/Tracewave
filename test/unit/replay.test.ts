import * as assert from 'node:assert/strict';
import {
  parseRecording,
  RecordingError,
  RunRecorder,
  serializeRecording,
  type Recording,
} from '../../src/core/recording';
import { nearestSpeed, ReplayPlayer, TRAIL_SECONDS, type Clock } from '../../src/core/replay';
import type {
  ActivityMessage,
  HeatResetMessage,
  NodeCount,
  ThreadStack,
} from '../../src/shared/protocol';

const graph = {
  nodes: [
    { id: 'a.py', kind: 'file' as const, file: 'a.py', name: 'a.py' },
    {
      id: 'a.py::f',
      kind: 'function' as const,
      file: 'a.py',
      parent: 'a.py',
      name: 'f',
      range: [0, 2] as [number, number],
    },
    {
      id: 'a.py::g',
      kind: 'function' as const,
      file: 'a.py',
      parent: 'a.py',
      name: 'g',
      range: [3, 5] as [number, number],
    },
  ],
  edges: [{ id: 'a.py::f->a.py::g', from: 'a.py::f', to: 'a.py::g', origin: 'static' as const }],
};
const stack = (...frames: string[]): ThreadStack[] => [{ thread: 1, name: 'MainThread', frames }];

/** f runs from 0 s, calls g at 1 s and 2 s; ends at 4 s. */
function sample(): Recording {
  const recorder = new RunRecorder(
    { created: '2026-12-19T10:00:00.000Z', mode: 'live', label: 'a.py' },
    5000,
  );
  recorder.add(5000, stack('a.py::f'), [{ node: 'a.py::f', count: 1 }]);
  recorder.add(6000, stack('a.py::g', 'a.py::f'), [{ node: 'a.py::g', count: 1 }]);
  recorder.add(6500, stack('a.py::f'), []);
  recorder.add(7000, stack('a.py::g', 'a.py::f'), [{ node: 'a.py::g', count: 3 }], {
    errors: [{ node: 'a.py::g', count: 1 }],
    exceptions: [{ node: 'a.py::g', type: 'ValueError', message: 'bad input' }],
    time: [{ node: 'a.py::g', total: 0.5, own: 0.25 }],
  });
  recorder.add(8000, [], []);
  return recorder.finish(9000, graph, ['a.py']);
}

class FakeClock implements Clock {
  time = 0;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private ids = 0;
  now(): number {
    return this.time;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.ids;
    this.timers.push({ at: this.time + ms, fn, id });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((t) => t.id !== handle);
  }
  /** Moves time forward, running timers in order. */
  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at);
      const next = this.timers[0];
      if (!next || next.at > end) break;
      this.timers.shift();
      this.time = next.at;
      next.fn();
    }
    this.time = end;
  }
}

interface Output {
  heat: NodeCount[][];
  activity: { stacks: ThreadStack[]; touched: NodeCount[] }[];
  playing: boolean[];
}

function player(recording = sample()): { p: ReplayPlayer; out: Output; clock: FakeClock } {
  const out: Output = { heat: [], activity: [], playing: [] };
  const clock = new FakeClock();
  const p = new ReplayPlayer(
    recording,
    {
      heat: (totals) => {
        out.heat.push(totals.counts);
      },
      activity: ({ stacks, touched }) => {
        out.activity.push({ stacks, touched });
      },
      state: (s) => out.playing.push(s.playing),
    },
    clock,
  );
  return { p, out, clock };
}

describe('core/recording', () => {
  it('records times relative to the start and the run length', () => {
    const r = sample();
    assert.deepEqual(
      r.frames.map((f) => f.t),
      [0, 1, 1.5, 2, 3],
    );
    assert.equal(r.duration, 4);
    assert.equal(r.truncated, false);
  });

  it('round-trips through .tracewave.jsonl', () => {
    const r = sample();
    const text = serializeRecording(r);
    assert.equal(text.split('\n').filter(Boolean).length, 1 + r.frames.length + 1);
    assert.deepEqual(parseRecording(text), r);
    assert.deepEqual(parseRecording(text.replace(/\n/g, '\r\n')), r);
  });

  it('stops recording frames after the cap and says so', () => {
    const recorder = new RunRecorder({ created: '', mode: 'demo', label: 'x' }, 0, 2);
    for (let i = 0; i < 5; i++) recorder.add(i * 10, [], []);
    const r = recorder.finish(100, graph, []);
    assert.equal(r.frames.length, 2);
    assert.equal(r.truncated, true);
    assert.equal(parseRecording(serializeRecording(r)).truncated, true);
  });

  it('rejects files that are not recordings, with a reason', () => {
    const text = serializeRecording(sample());
    const lines = text.trim().split('\n');
    const bad = (input: string, reason: RegExp): void =>
      assert.throws(
        () => parseRecording(input),
        (e: unknown) => e instanceof RecordingError && reason.test(e.message),
      );
    bad('', /not a Tracewave recording/);
    bad('{"hello":1}', /not a Tracewave recording/);
    bad(text.replace('"v":1', '"v":9'), /version 9/);
    bad([lines[0], '{"t":1,"stacks":"x","touched":[]}'].join('\n'), /line 2: malformed frame/);
    bad([lines[0], lines[3], lines[1]].join('\n'), /line 3: time goes backwards/);
    bad([lines[0], 'nope'].join('\n'), /line 2: not valid JSON/);
  });
});

describe('core/replay', () => {
  it('start shows the first frame (recorded at 0 s) as just entered', () => {
    const { p, out } = player();
    p.start();
    assert.deepEqual(out.heat, [[{ node: 'a.py::f', count: 0 }]]);
    assert.deepEqual(out.activity, [
      { stacks: stack('a.py::f'), touched: [{ node: 'a.py::f', count: 1 }] },
    ]);
  });

  it('plays every frame at its time and ends paused with the full counts', () => {
    const { p, out, clock } = player();
    p.start();
    p.play();
    const seenStacks: string[] = [];
    const counts: Record<string, number> = {};
    for (let ms = 0; ms < 5000; ms += 33) {
      clock.advance(33);
    }
    for (const a of out.activity) {
      seenStacks.push(a.stacks.map((s) => s.frames.join('<')).join('|'));
      for (const { node, count } of a.touched) counts[node] = (counts[node] ?? 0) + count;
    }
    assert.deepEqual(
      seenStacks.filter((s, i) => s !== seenStacks[i - 1]),
      ['a.py::f', 'a.py::g<a.py::f', 'a.py::f', 'a.py::g<a.py::f', ''],
    );
    assert.deepEqual(counts, { 'a.py::f': 1, 'a.py::g': 4 });
    assert.equal(p.ended, true);
    assert.equal(p.state.playing, false);
    assert.equal(out.playing[out.playing.length - 1], false);
  });

  it('speed scales time', () => {
    const { p, clock } = player();
    p.setSpeed(4);
    p.start();
    p.play();
    clock.advance(1100); // 4.4 s of recording at 4x
    assert.equal(p.ended, true);
    assert.equal(nearestSpeed(3), 2);
    assert.equal(nearestSpeed(100), 8);
  });

  it('seek gives the counts up to then, the stacks running then and the recent trail', () => {
    const { p, out } = player();
    p.seek(2.2);
    // f entered at 0 s (before the trail window), g at 1 s and 2 s (inside it: 0.7 .. 2.2 s).
    assert.ok(2.2 - TRAIL_SECONDS < 1);
    assert.deepEqual(out.heat.at(-1), [
      { node: 'a.py::f', count: 1 },
      { node: 'a.py::g', count: 0 },
    ]);
    assert.deepEqual(out.activity.at(-1), {
      stacks: stack('a.py::g', 'a.py::f'),
      touched: [{ node: 'a.py::g', count: 4 }],
    });
    // Seeking back works the same way.
    p.seek(0.5);
    assert.deepEqual(out.heat.at(-1), [{ node: 'a.py::f', count: 0 }]);
    assert.deepEqual(out.activity.at(-1), {
      stacks: stack('a.py::f'),
      touched: [{ node: 'a.py::f', count: 1 }],
    });
  });

  it('replays exceptions and time: in the totals after a seek, and as they happen', () => {
    const clock = new FakeClock();
    const totals: Omit<HeatResetMessage, 'type'>[] = [];
    const updates: Omit<ActivityMessage, 'type' | 't'>[] = [];
    const p = new ReplayPlayer(
      sample(),
      {
        heat: (t) => {
          totals.push(t);
        },
        activity: (u) => {
          updates.push(u);
        },
        state: () => undefined,
      },
      clock,
    );
    p.seek(2.5);
    const valueError = { node: 'a.py::g', type: 'ValueError', message: 'bad input' };
    assert.deepEqual(totals[0]?.errors, [{ node: 'a.py::g', count: 1 }]);
    assert.deepEqual(totals[0]?.exceptions, [valueError]);
    assert.deepEqual(totals[0]?.time, [{ node: 'a.py::g', total: 0.5, own: 0.25 }]);
    p.seek(0);
    assert.equal(totals[1]?.errors, undefined, 'nothing yet at the start');
    p.play();
    clock.advance(5000);
    const late = updates.find((u) => u.exceptions !== undefined);
    assert.deepEqual(late?.errors, [{ node: 'a.py::g', count: 1 }]);
    assert.deepEqual(late?.exceptions, [valueError]);
    assert.deepEqual(late?.time, [{ node: 'a.py::g', total: 0.5, own: 0.25 }]);
  });

  it('pause stops time; play after the end starts over', () => {
    const { p, out, clock } = player();
    p.start();
    p.play();
    clock.advance(1200);
    p.pause();
    const at = p.state.t;
    clock.advance(2000);
    assert.equal(p.state.t, at);
    p.seek(99);
    assert.equal(p.state.t, 4);
    p.play();
    assert.equal(p.state.t, 0);
    assert.deepEqual(out.heat.at(-1), [{ node: 'a.py::f', count: 0 }]);
    p.dispose();
  });
});
