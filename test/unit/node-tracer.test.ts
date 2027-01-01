import * as assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import {
  CodeTable,
  coverageCounts,
  describeThrown,
  functionName,
  lastStack,
  lineAt,
  lineStarts,
  profileTimes,
  sampledCalls,
  ProjectFilter,
  type CpuProfile,
} from '../../src/node-tracer/model';

const ROOT = resolve(__dirname, '../../..');
const FIXTURE = join(ROOT, 'test/fixtures/node-live');
const PRELOAD = join(ROOT, 'dist/node-tracer/preload.cjs');
const win = process.platform === 'win32';
const url = (path: string): string => `file:///${path.replace(/\\/g, '/').replace(/^\//, '')}`;

describe('node-tracer/model', () => {
  it('time lost while the profiler restarts is shared among the samples', () => {
    const file = url(win ? 'C:/w/a.js' : '/w/a.js');
    const callFrame = { functionName: 'spin', url: file, lineNumber: 1, columnNumber: 0 };
    const profile: CpuProfile = {
      nodes: [{ id: 1, callFrame }],
      samples: [1, 1, 1, 1],
      timeDeltas: [500, 20_000, 20_000, 20_000],
      startTime: 1_000_000,
      endTime: 1_080_000,
    };
    const filter = new ProjectFilter(win ? 'C:\\w' : '/w');
    const own = (previousEnd?: number): number =>
      [...profileTimes(profile, filter, new CodeTable(), previousEnd).values()][0]?.own ?? 0;
    assert.ok(Math.abs(own() - 0.08) < 1e-9, 'the first profile has nothing before it');
    assert.ok(Math.abs(own(980_000) - 0.1) < 1e-9, '20 ms gap included');
    assert.ok(Math.abs(own(0) - 0.16) < 1e-9, 'a long gap is not invented as running time');
  });

  it('lines from offsets', () => {
    const starts = lineStarts('ab\ncd\n\nef');
    assert.deepEqual(starts, [0, 3, 6, 7]);
    assert.equal(lineAt(starts, 0), 1);
    assert.equal(lineAt(starts, 4), 2);
    assert.equal(lineAt(starts, 6), 3);
    assert.equal(lineAt(starts, 8), 4);
  });

  it('project filter: inside the root, not node_modules, not the tracer, not node: internals', () => {
    const root = win ? 'C:\\w\\app' : '/w/app';
    const f = new ProjectFilter(root, [win ? 'C:\\w\\app\\tools' : '/w/app/tools']);
    assert.ok(f.file(url(win ? 'C:/w/app/src/a.js' : '/w/app/src/a.js')));
    assert.equal(
      f.file(url(win ? 'C:/w/app/node_modules/x/i.js' : '/w/app/node_modules/x/i.js')),
      undefined,
    );
    assert.equal(f.file(url(win ? 'C:/w/app/tools/t.js' : '/w/app/tools/t.js')), undefined);
    assert.equal(f.file(url(win ? 'C:/w/other/a.js' : '/w/other/a.js')), undefined);
    assert.equal(f.file(url(win ? 'C:/w/app2/a.js' : '/w/app2/a.js')), undefined);
    assert.equal(f.file('node:internal/main'), undefined);
    // Type-stripped TypeScript is reported by plain path.
    assert.ok(f.file(win ? 'C:\\w\\app\\src\\a.ts' : '/w/app/src/a.ts'));
  });

  it('names: unnamed code at 0:0 is the module, other unnamed functions are anonymous', () => {
    assert.equal(functionName('', 0, 0), '<module>');
    assert.equal(functionName('', 4, 10), '<anonymous>');
    assert.equal(functionName('total', 0, 0), 'total');
    const codes = new CodeTable();
    const a = codes.id('/a.js', 1, 'parse');
    assert.notEqual(codes.id('/a.js', 1, '<module>'), a, 'same line, different function');
    assert.equal(codes.id('/a.js', 1, 'parse'), a);
    assert.deepEqual(
      codes.takeNew().map((c) => c.name),
      ['parse', '<module>'],
    );
    assert.deepEqual(codes.takeNew(), []);
  });

  it('the last sample becomes a bottom-first stack of project frames, with its busiest line', () => {
    const root = win ? 'C:\\w' : '/w';
    const file = url(win ? 'C:/w/a.js' : '/w/a.js');
    const frame = (functionName: string, u: string, lineNumber: number) => ({
      functionName,
      url: u,
      lineNumber,
      columnNumber: 2,
    });
    const profile: CpuProfile = {
      nodes: [
        { id: 1, callFrame: frame('(root)', '', -1), children: [2] },
        { id: 2, callFrame: frame('main', file, 9), children: [3] },
        { id: 3, callFrame: frame('forEach', 'node:internal/x', 0), children: [4] },
        {
          id: 4,
          callFrame: frame('step', file, 2),
          positionTicks: [
            { line: 4, ticks: 2 },
            { line: 5, ticks: 9 },
          ],
        },
      ],
      samples: [2, 4, 4],
    };
    const codes = new CodeTable();
    const sampled = lastStack(profile, new ProjectFilter(root), codes);
    const names = new Map(codes.takeNew().map((c) => [c.id, `${c.name}@${c.line}`]));
    assert.deepEqual(
      sampled.stack.map((id) => names.get(id)),
      ['main@10', 'step@3'],
    );
    assert.deepEqual(sampled.line, [sampled.stack[1], 5]);
    assert.deepEqual(lastStack({ nodes: [], samples: [] }, new ProjectFilter(root), codes), {
      stack: [],
    });
  });

  it('describes thrown values: errors by class and message, other values by type', () => {
    assert.deepEqual(
      describeThrown({
        type: 'object',
        subtype: 'error',
        className: 'TypeError',
        description:
          "TypeError: Cannot read properties of null (reading 'x')\n    at boom (a.js:1:2)",
      }),
      ['TypeError', "Cannot read properties of null (reading 'x')"],
    );
    assert.deepEqual(
      describeThrown({
        type: 'object',
        subtype: 'error',
        className: 'ParseError',
        description: 'ParseError\n    at x',
      }),
      ['ParseError', ''],
    );
    assert.deepEqual(describeThrown({ type: 'string', value: 'oops' }), ['string', 'oops']);
    assert.deepEqual(describeThrown({ type: 'number', value: 42, description: '42' }), [
      'number',
      '42',
    ]);
    assert.deepEqual(
      describeThrown({ type: 'object', className: 'Object', description: 'Object' }),
      ['Object', 'Object'],
    );
    assert.equal(describeThrown({ type: 'string', value: 'x'.repeat(500) })[1].length, 300);
    assert.deepEqual(describeThrown(undefined), ['Error', '']);
  });

  it('times functions from profile samples: own for the innermost, total once per stack', () => {
    const root = win ? 'C:\\w' : '/w';
    const file = url(win ? 'C:/w/a.js' : '/w/a.js');
    const frame = (functionName: string, u: string, lineNumber: number) => ({
      functionName,
      url: u,
      lineNumber,
      columnNumber: 2,
    });
    const profile: CpuProfile = {
      nodes: [
        { id: 1, callFrame: frame('(root)', '', -1), children: [2, 6] },
        { id: 2, callFrame: frame('main', file, 0), children: [3] },
        { id: 3, callFrame: frame('rec', file, 4), children: [4] },
        { id: 4, callFrame: frame('rec', file, 4), children: [5] },
        { id: 5, callFrame: frame('readFileSync', 'node:fs', 10) },
        { id: 6, callFrame: frame('(idle)', '', -1) },
      ],
      // main, rec>rec, rec>rec>readFileSync (library time counts for rec), idle
      samples: [2, 4, 5, 6],
      timeDeltas: [0, 1000, 2000, 3000],
    };
    const codes = new CodeTable();
    const times = profileTimes(profile, new ProjectFilter(root), codes);
    const names = new Map(codes.takeNew().map((c) => [c.id, c.name]));
    const byName = Object.fromEntries(
      [...times].map(([id, t]) => [
        names.get(id),
        { total: +t.total.toFixed(6), own: +t.own.toFixed(6) },
      ]),
    );
    // Each sample lasts until the next: 1 ms, 2 ms, 3 ms; the last (idle) one counts for nothing.
    assert.deepEqual(byName, {
      main: { total: 0.006, own: 0.001 },
      rec: { total: 0.005, own: 0.005 },
    });
  });

  it('stacks only: calls from samples, ignoring samples that lost the top frames', () => {
    const root = win ? 'C:\\w' : '/w';
    const file = url(win ? 'C:/w/a.js' : '/w/a.js');
    const frame = (functionName: string, lineNumber: number, u = file) => ({
      functionName,
      url: u,
      lineNumber,
      columnNumber: 2,
    });
    const profile: CpuProfile = {
      nodes: [
        { id: 1, callFrame: frame('(root)', -1, ''), children: [2, 9] },
        { id: 2, callFrame: frame('main', 0), children: [3, 4] },
        { id: 3, callFrame: frame('spin', 4), children: [5] },
        { id: 4, callFrame: frame('step', 8) },
        { id: 5, callFrame: frame('now', 1, 'node:internal') },
        { id: 9, callFrame: frame('(garbage collector)', -1, '') },
      ],
      // spin, a sample that lost spin, GC, spin again (same call), then spin returns (main for
      // RETURN_SAMPLES samples) and step is called twice.
      samples: [3, 2, 9, 5, ...Array<number>(10).fill(2), 4, ...Array<number>(10).fill(2), 4],
    };
    const codes = new CodeTable();
    const filter = new ProjectFilter(root);
    const first = sampledCalls(profile, filter, codes, []);
    const names = new Map(codes.takeNew().map((c) => [c.id, c.name]));
    const byName = (counts: Map<number, number>) =>
      Object.fromEntries([...counts].map(([id, n]) => [names.get(id), n]));
    assert.deepEqual(byName(first.counts), { main: 1, spin: 1, step: 2 });
    // The next profile goes on from the last stack: main > step is still the same call.
    const next = sampledCalls({ ...profile, samples: [4, 4] }, filter, codes, first.last);
    assert.deepEqual(byName(next.counts), {});
  });

  it('coverage counts per function, by start line', () => {
    const root = win ? 'C:\\w' : '/w';
    const path = win ? 'C:\\w\\a.js' : '/w/a.js';
    const source = 'function a() {}\nfunction b() {\n}\n';
    const codes = new CodeTable();
    const counts = coverageCounts(
      [
        {
          url: url(path),
          functions: [
            { functionName: '', ranges: [{ startOffset: 0, count: 1 }] },
            { functionName: 'a', ranges: [{ startOffset: 0, count: 0 }] },
            { functionName: 'b', ranges: [{ startOffset: 16, count: 7 }] },
          ],
        },
        {
          url: 'node:internal/x',
          functions: [{ functionName: 'z', ranges: [{ startOffset: 0, count: 9 }] }],
        },
      ],
      new ProjectFilter(root),
      codes,
      () => lineStarts(source),
    );
    const names = new Map(codes.takeNew().map((c) => [c.id, `${c.name}@${c.line}`]));
    assert.deepEqual(Object.fromEntries([...counts].map(([id, n]) => [names.get(id), n])), {
      '<module>@1': 1,
      'b@2': 7,
    });
  });
});

interface Collected {
  code: number | null;
  stdout: string;
  stderr: string;
  messages: Record<string, unknown>[];
}

/** Runs `node --require preload <script>` against a fake extension and collects what it sent. */
function trace(script: string, env: Record<string, string> = {}): Promise<Collected> {
  return new Promise((done, fail) => {
    const messages: Record<string, unknown>[] = [];
    const server = createServer((socket) => {
      let buffer = '';
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
          messages.push(JSON.parse(buffer.slice(0, i)) as Record<string, unknown>);
          buffer = buffer.slice(i + 1);
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const child = spawn(process.execPath, ['--require', PRELOAD, script], {
        cwd: FIXTURE,
        env: {
          ...process.env,
          TRACEWAVE_PORT: String(port),
          TRACEWAVE_TOKEN: 'secret',
          TRACEWAVE_ROOT: FIXTURE,
          ...env,
        },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf8')));
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')));
      child.on('error', fail);
      child.on('exit', (code) => {
        setTimeout(() => {
          server.close();
          done({ code, stdout, stderr, messages });
        }, 100);
      });
    });
  });
}

function plain(script: string): { code: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [script], { cwd: FIXTURE, encoding: 'utf8' });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Sums of counts, errors and the set of stacks, by "name@line". */
function summary(messages: Record<string, unknown>[]) {
  const names = new Map<number, string>();
  for (const m of messages)
    if (m['k'] === 'code')
      names.set(m['id'] as number, `${String(m['name'])}@${String(m['line'])}`);
  const counts: Record<string, number> = {};
  const errors: Record<string, number> = {};
  const stacks = new Set<string>();
  for (const m of messages) {
    if (m['k'] !== 'batch') continue;
    for (const [id, n] of Object.entries(m['counts'] as Record<string, number>)) {
      const key = names.get(Number(id)) ?? id;
      counts[key] = (counts[key] ?? 0) + n;
    }
    for (const [id, n] of Object.entries(m['errors'] as Record<string, number>)) {
      const key = names.get(Number(id)) ?? id;
      errors[key] = (errors[key] ?? 0) + n;
    }
    for (const s of Object.values(m['stacks'] as Record<string, number[]>)) {
      stacks.add(s.map((id) => names.get(id)).join(' > '));
    }
  }
  return { counts, errors, stacks };
}

describe('node-tracer (end to end)', function () {
  this.timeout(30_000);

  before(function () {
    if (!existsSync(PRELOAD)) {
      const r = spawnSync(process.execPath, ['esbuild.mjs'], { cwd: ROOT, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    }
  });

  it('a short script: same output, exact counts, hello and bye', async () => {
    const r = await trace('main.js');
    const p = plain('main.js');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, p.stdout);
    assert.equal(r.stderr, p.stderr);
    assert.deepEqual(r.messages[0], {
      k: 'hello',
      v: 1,
      token: 'secret',
      py: process.version,
      impl: 'node',
      pid: (r.messages[0] as { pid: number }).pid,
    });
    assert.deepEqual(r.messages[r.messages.length - 1], { k: 'bye', exit: 0 });
    const { counts } = summary(r.messages);
    assert.equal(counts['main@3'], 1);
    assert.equal(counts['add@6'], 3);
    assert.equal(counts['total@11'], 1);
    assert.equal(counts['Cart@2'], 1, 'the constructor');
    assert.equal(counts['<anonymous>@12'], 3, 'the reduce callback');
    assert.equal(counts['<module>@1'], 2, 'main.js and lib/cart.js run once each');
  });

  it('exceptions: the function that threw, caught or not; exit code and stderr unchanged', async () => {
    const r = await trace('errors.js');
    const p = plain('errors.js');
    assert.equal(r.code, 1);
    assert.equal(r.stdout, p.stdout);
    assert.equal(
      r.stderr.replace(/\(.*?\)|node:\S+/g, ''),
      p.stderr.replace(/\(.*?\)|node:\S+/g, ''),
    );
    assert.doesNotMatch(r.stderr, /debugger|\[tracewave\]/i);
    const { errors } = summary(r.messages);
    assert.deepEqual(errors, { 'parse@1': 2, 'boom@15': 1 });
    const exc: Record<string, unknown> = {};
    const names = new Map(
      r.messages
        .filter((m) => m['k'] === 'code')
        .map((m) => [m['id'], `${String(m['name'])}@${String(m['line'])}`]),
    );
    for (const m of r.messages) {
      if (m['k'] !== 'batch') continue;
      for (const [id, info] of Object.entries(m['exc'] as Record<string, unknown>))
        exc[names.get(Number(id)) ?? id] = info;
    }
    assert.deepEqual(exc, {
      'parse@1': ['Error', 'not a number: y'],
      'boom@15': ['TypeError', "Cannot read properties of null (reading 'missing')"],
    });
    assert.deepEqual(r.messages[r.messages.length - 1], { k: 'bye', exit: 1 });
  });

  it('sees the stack while the event loop is blocked, with no calls counted', async () => {
    const r = await trace('blocked.js');
    assert.equal(r.code, 0, r.stderr);
    const { stacks } = summary(r.messages);
    assert.ok(stacks.has('<module>@1 > spin@13'), [...stacks].join(' | '));
    // Seen while spinning (the final batch has no stack), and nothing counted from then on:
    // the tracer then goes quiet, which is what the stuck hint relies on.
    const batches = r.messages.filter((m) => m['k'] === 'batch');
    const names = new Map(
      r.messages.filter((m) => m['k'] === 'code').map((m) => [m['id'], m['name']]),
    );
    const first = batches.findIndex((m) => {
      const s = Object.values(m['stacks'] as Record<string, number[]>)[0];
      return names.get(s?.[s.length - 1]) === 'spin';
    });
    assert.ok(first >= 0);
    for (const m of batches.slice(first + 1)) {
      const counted = Object.keys(m['counts'] as object).map((id) => names.get(Number(id)));
      assert.ok(!counted.includes('step'), `step counted after spin began: ${counted.join(',')}`);
    }
  });

  it('times functions: a 700 ms busy loop shows as its own time', async () => {
    const r = await trace('blocked.js');
    const names = new Map(
      r.messages.filter((m) => m['k'] === 'code').map((m) => [m['id'], String(m['name'])]),
    );
    const total: Record<string, number> = {};
    const own: Record<string, number> = {};
    for (const m of r.messages) {
      if (m['k'] !== 'batch') continue;
      for (const [id, [t, o]] of Object.entries(m['time'] as Record<string, [number, number]>)) {
        const name = names.get(Number(id)) ?? id;
        total[name] = (total[name] ?? 0) + t;
        own[name] = (own[name] ?? 0) + o;
      }
    }
    assert.ok((own['spin'] ?? 0) > 0.5 && (own['spin'] ?? 0) < 1, `spin own ${own['spin']}`);
    assert.ok(
      (total['work'] ?? 0) > 0.25 && (total['work'] ?? 0) < 0.7,
      `work total ${total['work']}`,
    );
    assert.ok((total['<module>'] ?? 0) >= (own['spin'] ?? 0), 'the module includes everything');
  });

  it('stacks only (TRACEWAVE_MODE=sample): no coverage, calls and time from samples', async () => {
    const r = await trace('blocked.js', { TRACEWAVE_MODE: 'sample' });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'done');
    const hello = r.messages.find((m) => m['k'] === 'hello');
    assert.equal(hello?.['impl'], 'node sampling');
    const s = summary(r.messages);
    // Each function is called once from the module. Counts are estimates: V8 can drop frames for
    // longer than RETURN_SAMPLES on a slow machine (4 seen on Linux CI), which looks like another
    // call. What must never happen is a call per sample (about 400 for work, 700 for spin).
    for (const name of ['spin@13', 'work@6']) {
      const n = s.counts[name] ?? 0;
      assert.ok(n >= 1 && n <= 10, `${name}: ${JSON.stringify(s.counts)}`);
    }
    assert.ok(s.stacks.has('<module>@1 > spin@13'), [...s.stacks].join(' | '));
    let spinOwn = 0;
    const names = new Map(
      r.messages.filter((m) => m['k'] === 'code').map((m) => [m['id'], String(m['name'])]),
    );
    for (const m of r.messages) {
      if (m['k'] !== 'batch') continue;
      for (const [id, [, o]] of Object.entries(m['time'] as Record<string, [number, number]>)) {
        if (names.get(Number(id)) === 'spin') spinOwn += o;
      }
    }
    assert.ok(spinOwn > 0.5 && spinOwn < 1, `spin own ${spinOwn}`);
  });

  it('ES modules', async () => {
    const r = await trace('module.mjs');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'double 42');
    assert.equal(summary(r.messages).counts['double@1'], 1);
  });

  it('TypeScript through Node type stripping (when this Node has it)', async function () {
    const features = process.features as { typescript?: string | false };
    if (!features.typescript) this.skip();
    const r = await trace('typed.ts');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'total 7');
    const { counts } = summary(r.messages);
    assert.equal(counts['price@6'], 2);
    assert.equal(counts['total@10'], 1);
  });

  it('runs untraced, with one warning, when VS Code is not listening', async () => {
    const r = await trace('main.js', { TRACEWAVE_PORT: '1' });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, plain('main.js').stdout);
    assert.match(r.stderr, /^\[tracewave\] could not start tracing .*running untraced\n$/);
  });
});
