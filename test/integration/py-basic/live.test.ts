import * as assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { activate } from '../helpers';

// Workspace: test/fixtures/py-basic. Needs Python 3.9+ on PATH (or TRACEWAVE_PYTHON).
describe('live mode (py-basic)', function () {
  this.timeout(90_000);

  it('runs main.py under the tracer: same output, and the map sees the calls', async () => {
    const api = await activate();
    api.loadPyBasicDemo(); // no Python language server in tests: use the hardcoded map
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder);
    const python =
      process.env['TRACEWAVE_PYTHON'] ?? (process.platform === 'win32' ? 'python' : 'python3');
    const result = await api.runLive(vscode.Uri.joinPath(folder.uri, 'main.py'), python);
    assert.ok(result, 'the run did not start');
    assert.equal(result.exitCode, 0, result.output);
    assert.ok(result.traced, `the tracer did not connect:\n${result.output}`);
    assert.match(result.output, /TOTAL\s+\$51\.83/);
    assert.doesNotMatch(result.output, /\[tracewave\]/);
    for (const node of [
      'main.py::main',
      'shop/orders.py::load_orders',
      'shop/orders.py::parse_line',
      'shop/pricing.py::total',
      'shop/report.py::Formatter.money',
      'shop/report.py::print_report',
    ]) {
      assert.ok(result.seen.includes(node), `${node} never ran: ${result.seen.join(', ')}`);
    }
  });

  it('records the run; replaying the saved recording reproduces its calls', async () => {
    const api = await activate();
    const recording = api.lastRecording();
    assert.ok(recording, 'the live run was not recorded');
    assert.equal(recording.header.mode, 'live');
    assert.ok(recording.frames.length > 0);
    assert.ok(recording.header.graph.nodes.some((n) => n.id === 'shop/pricing.py::total'));
    const live = api.heatCounts();
    assert.ok((live['shop/pricing.py::total'] ?? 0) > 0, JSON.stringify(live));

    const dir = mkdtempSync(join(tmpdir(), 'tracewave-'));
    try {
      const file = vscode.Uri.file(join(dir, 'run.tracewave.jsonl'));
      const replayed = await api.saveAndReplay(file, 8);
      assert.ok(replayed, 'the recording did not open');
      assert.equal(replayed.frames.length, recording.frames.length);
      // After replaying to the end, the map holds the same call counts as after the live run.
      assert.deepEqual(api.heatCounts(), live);
      api.closeReplay();
      assert.deepEqual(api.heatCounts(), live, 'closing the replay restores the counts of the run');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('compares two runs: nothing changed against itself, a new failure shows', async () => {
    const api = await activate();
    const recording = api.lastRecording();
    assert.ok(recording);
    const live = api.heatCounts();
    assert.equal(await api.compare(recording, recording), 0);
    // The map shows the later run's calls while comparing.
    assert.deepEqual(api.heatCounts(), live);
    const failing = {
      ...recording,
      frames: [
        ...recording.frames,
        {
          t: recording.duration,
          stacks: [],
          touched: [],
          errors: [{ node: 'shop/pricing.py::total', count: 1 }],
        },
      ],
    };
    assert.equal(await api.compare(recording, failing), 1);
    api.closeCompare();
    assert.deepEqual(api.heatCounts(), live, 'closing the comparison restores the counts');
  });
});
