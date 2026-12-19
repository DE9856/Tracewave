import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { activate } from '../helpers';

// Workspace: test/fixtures/node-debug, mapped by the built-in TypeScript server, run under Node
// with the bundled inspector-based tracer. Needs `node` on PATH.
describe('live mode (node-debug, JavaScript)', function () {
  this.timeout(90_000);

  it('runs main.js under the Node tracer: same output, and the map sees the calls', async () => {
    const api = await activate();
    const graph = await api.staticGraph();
    assert.ok(graph.nodes.some((n) => n.id === 'lib/money.js::round'));
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder);
    const result = await api.runLive(vscode.Uri.joinPath(folder.uri, 'main.js'), 'node');
    assert.ok(result, 'the run did not start');
    assert.equal(result.exitCode, 0, result.output);
    assert.ok(result.traced, `the tracer did not connect:\n${result.output}`);
    assert.match(result.output, /total 5\.26/);
    assert.doesNotMatch(result.output, /\[tracewave\]/);
    for (const node of ['main.js::main', 'lib/cart.js::total', 'lib/money.js::round']) {
      assert.ok(result.seen.includes(node), `${node} never ran: ${result.seen.join(', ')}`);
    }
    const heat = api.heatCounts();
    assert.equal(heat['lib/money.js::round'], 1, JSON.stringify(heat));
  });
});
