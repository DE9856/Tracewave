import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { TracewaveTestApi } from '../../src/extension';

async function waitFor(condition: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Condition not met within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function activate(): Promise<TracewaveTestApi> {
  const extension = vscode.extensions.all.find(
    (e) => (e.packageJSON as { name?: string }).name === 'tracewave',
  ) as vscode.Extension<TracewaveTestApi> | undefined;
  assert.ok(extension, 'Tracewave extension not found');
  return extension.activate();
}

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
    await api.openNode('shop/pricing.py::apply_discount');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'no active editor');
    assert.ok(editor.document.uri.path.endsWith('/shop/pricing.py'), editor.document.uri.path);
    assert.equal(editor.selection.start.line, 13);
    assert.match(editor.document.lineAt(13).text, /^def apply_discount\(/);
  });
});
