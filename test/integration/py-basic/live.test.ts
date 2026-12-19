import * as assert from 'node:assert/strict';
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
});
