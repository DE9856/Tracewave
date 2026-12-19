import * as assert from 'node:assert/strict';
import { DebugState, exceptionFromInfo } from '../../src/core/debug-state';

const frame = (id: number, path: string | undefined, line: number) => ({
  id,
  name: `f${id}`,
  line,
  ...(path ? { source: { path } } : { source: { sourceReference: 7 } }),
});

function stackRequest(seq: number, threadId: number, startFrame?: number) {
  return { type: 'request', seq, command: 'stackTrace', arguments: { threadId, startFrame } };
}

function stackResponse(requestSeq: number, frames: unknown[]) {
  return {
    type: 'response',
    request_seq: requestSeq,
    command: 'stackTrace',
    success: true,
    body: { stackFrames: frames },
  };
}

const stopped = (threadId: number, all = false) => ({
  type: 'event',
  event: 'stopped',
  body: { threadId, reason: 'breakpoint', allThreadsStopped: all },
});

describe('core/debug-state', () => {
  it('builds a stack from paged stackTrace responses and converts lines to 0-based', () => {
    const s = new DebugState();
    s.startSession('a', 'Launch');
    s.onMessage('a', stopped(1));
    s.onRequest('a', stackRequest(10, 1));
    s.onMessage('a', stackResponse(10, [frame(100, '/w/a.js', 5)]));
    s.onRequest('a', stackRequest(11, 1, 1));
    s.onMessage('a', stackResponse(11, [frame(101, '/w/b.js', 9), frame(102, undefined, 1)]));
    const [t] = s.stoppedThreads();
    assert.equal(t?.thread, 1);
    assert.deepEqual(
      t?.frames.map((f) => [f.id, f.path, f.line]),
      [
        [100, '/w/a.js', 4],
        [101, '/w/b.js', 8],
        [102, undefined, 0],
      ],
    );
  });

  it('names threads from the threads response', () => {
    const s = new DebugState();
    s.startSession('a', 'Launch');
    s.onMessage('a', {
      type: 'response',
      command: 'threads',
      request_seq: 3,
      success: true,
      body: {
        threads: [
          { id: 1, name: 'MainThread' },
          { id: 2, name: 'worker' },
        ],
      },
    });
    s.onMessage('a', stopped(1));
    s.onRequest('a', stackRequest(10, 1));
    s.onMessage('a', stackResponse(10, [frame(100, '/w/a.js', 5)]));
    assert.equal(s.stoppedThreads()[0]?.name, 'MainThread');
  });

  it('remembers why each thread stopped, with a stop number per stop', () => {
    const s = new DebugState();
    s.startSession('a', 'Launch');
    s.onMessage('a', {
      type: 'event',
      event: 'stopped',
      body: { threadId: 1, reason: 'exception' },
    });
    s.onRequest('a', stackRequest(10, 1));
    s.onMessage('a', stackResponse(10, [frame(100, '/w/a.js', 5)]));
    const first = s.stoppedThreads()[0];
    assert.equal(first?.reason, 'exception');
    s.onRequest('a', { type: 'request', seq: 11, command: 'continue', arguments: { threadId: 1 } });
    s.onMessage('a', stopped(1));
    s.onRequest('a', stackRequest(12, 1));
    s.onMessage('a', stackResponse(12, [frame(100, '/w/a.js', 5)]));
    const second = s.stoppedThreads()[0];
    assert.equal(second?.reason, 'breakpoint');
    assert.ok((second?.stop ?? 0) > (first?.stop ?? 0));
  });

  it('takes the exception type and message from the exceptionInfo response', () => {
    const s = new DebugState();
    s.startSession('a', 'Launch');
    s.onMessage('a', {
      type: 'event',
      event: 'stopped',
      body: { threadId: 1, reason: 'exception' },
    });
    s.onRequest('a', stackRequest(10, 1));
    s.onMessage('a', stackResponse(10, [frame(100, '/w/a.py', 5)]));
    assert.equal(s.stoppedThreads()[0]?.exception, undefined);
    s.onRequest('a', {
      type: 'request',
      seq: 11,
      command: 'exceptionInfo',
      arguments: { threadId: 1 },
    });
    const before = s.changes;
    s.onMessage('a', {
      type: 'response',
      request_seq: 11,
      command: 'exceptionInfo',
      success: true,
      body: { exceptionId: 'builtins.ValueError', description: 'bad input', breakMode: 'always' },
    });
    assert.ok(s.changes > before);
    assert.deepEqual(s.stoppedThreads()[0]?.exception, {
      type: 'ValueError',
      message: 'bad input',
    });
  });

  it('reads the exception info shapes of common adapters', () => {
    // debugpy
    assert.deepEqual(
      exceptionFromInfo({ exceptionId: 'ZeroDivisionError', description: 'division by zero' }),
      {
        type: 'ZeroDivisionError',
        message: 'division by zero',
      },
    );
    // js-debug: the description is the stack
    assert.deepEqual(
      exceptionFromInfo({
        exceptionId: 'TypeError',
        description:
          "TypeError: Cannot read properties of null (reading 'x')\n    at boom (/w/a.js:3:9)",
      }),
      { type: 'TypeError', message: "Cannot read properties of null (reading 'x')" },
    );
    // details win, Java-style qualified names shortened
    assert.deepEqual(
      exceptionFromInfo({
        exceptionId: 'x',
        details: { typeName: 'java.lang.IllegalStateException', message: 'closed' },
      }),
      { type: 'IllegalStateException', message: 'closed' },
    );
    assert.deepEqual(exceptionFromInfo({}), { type: 'Exception', message: '' });
  });

  it('respects linesStartAt1: false', () => {
    const s = new DebugState();
    s.startSession('a', 'x');
    s.onRequest('a', {
      type: 'request',
      seq: 1,
      command: 'initialize',
      arguments: { linesStartAt1: false },
    });
    s.onMessage('a', stopped(1));
    s.onRequest('a', stackRequest(2, 1));
    s.onMessage('a', stackResponse(2, [frame(1, '/w/a.js', 5)]));
    assert.equal(s.stoppedThreads()[0]?.frames[0]?.line, 5);
  });

  it('clears stacks when the user steps or continues, and on continued/terminated events', () => {
    const s = new DebugState();
    s.startSession('a', 'x');
    const stop = (seq: number): void => {
      s.onMessage('a', stopped(1));
      s.onRequest('a', stackRequest(seq, 1));
      s.onMessage('a', stackResponse(seq, [frame(1, '/w/a.js', 1)]));
      assert.equal(s.stoppedThreads().length, 1);
    };
    stop(1);
    s.onRequest('a', { type: 'request', seq: 2, command: 'next', arguments: { threadId: 1 } });
    assert.equal(s.stoppedThreads().length, 0);
    stop(3);
    s.onMessage('a', { type: 'event', event: 'continued', body: { threadId: 1 } });
    assert.equal(s.stoppedThreads().length, 0);
    stop(4);
    s.onMessage('a', { type: 'event', event: 'terminated' });
    assert.equal(s.stoppedThreads().length, 0);
  });

  it('ignores a stack that arrives after its thread resumed', () => {
    const s = new DebugState();
    s.startSession('a', 'x');
    s.onMessage('a', stopped(1));
    s.onRequest('a', stackRequest(1, 1));
    s.onRequest('a', { type: 'request', seq: 2, command: 'continue', arguments: { threadId: 1 } });
    s.onMessage('a', stackResponse(1, [frame(1, '/w/a.js', 1)]));
    assert.equal(s.stoppedThreads().length, 0);
  });

  it('accepts other threads after allThreadsStopped; a single-thread step keeps them', () => {
    const s = new DebugState();
    s.startSession('a', 'x');
    s.onMessage('a', stopped(1, true));
    for (const [seq, thread] of [
      [1, 1],
      [2, 2],
    ] as const) {
      s.onRequest('a', stackRequest(seq, thread));
      s.onMessage('a', stackResponse(seq, [frame(seq, '/w/a.js', seq)]));
    }
    assert.deepEqual(
      s.stoppedThreads().map((t) => t.thread),
      [1, 2],
    );
    s.onRequest('a', {
      type: 'request',
      seq: 3,
      command: 'next',
      arguments: { threadId: 1, singleThread: true },
    });
    assert.deepEqual(
      s.stoppedThreads().map((t) => t.thread),
      [2],
    );
  });

  it('keeps sessions apart and forgets ended ones', () => {
    const s = new DebugState();
    s.startSession('a', 'A');
    s.startSession('b', 'B');
    for (const session of ['a', 'b']) {
      s.onMessage(session, stopped(1));
      s.onRequest(session, stackRequest(1, 1));
      s.onMessage(session, stackResponse(1, [frame(1, `/w/${session}.js`, 1)]));
    }
    assert.deepEqual(
      s.stoppedThreads().map((t) => t.session),
      ['a', 'b'],
    );
    s.endSession('a');
    assert.deepEqual(
      s.stoppedThreads().map((t) => t.session),
      ['b'],
    );
    s.onMessage('a', stopped(1)); // late message for an ended session: ignored
    assert.equal(s.stoppedThreads().length, 1);
  });

  it('counts changes so callers can skip redundant updates', () => {
    const s = new DebugState();
    s.startSession('a', 'x');
    const before = s.changes;
    s.onMessage('a', { type: 'event', event: 'output', body: { output: 'hi' } });
    assert.equal(s.changes, before);
    s.onMessage('a', stopped(1));
    assert.ok(s.changes > before);
  });
});
