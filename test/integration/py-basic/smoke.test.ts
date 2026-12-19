import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { activate, waitFor } from '../helpers';

// Workspace: test/fixtures/py-basic (see .vscode-test.mjs).
describe('smoke', () => {
  it('"Tracewave: Open Map" opens the panel and the webview connects', async () => {
    const api = await activate();
    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes('tracewave.openMap'), 'command not registered');

    await vscode.commands.executeCommand('tracewave.openMap');
    await waitFor(() => api.mapStatus() === 'connected', 15_000);

    const tab = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .find(
        (t) =>
          t.input instanceof vscode.TabInputWebview && t.input.viewType.endsWith('tracewave.map'),
      );
    assert.ok(tab, 'map panel tab not found');
  });

  it('opening a node shows its file with the function line selected', async () => {
    const api = await activate();
    // Extensions are disabled in tests, so there is no Python language server: use the demo graph.
    api.loadPyBasicDemo();
    await api.openNode('shop/pricing.py::apply_discount');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'no active editor');
    assert.ok(editor.document.uri.path.endsWith('/shop/pricing.py'), editor.document.uri.path);
    assert.equal(editor.selection.start.line, 13);
    assert.match(editor.document.lineAt(13).text, /^def apply_discount\(/);
  });
});
