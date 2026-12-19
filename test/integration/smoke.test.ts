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

describe('smoke', () => {
  it('"Tracewave: Open Map" opens the panel and the webview connects', async () => {
    const extension = vscode.extensions.all.find(
      (e) => (e.packageJSON as { name?: string }).name === 'tracewave',
    ) as vscode.Extension<TracewaveTestApi> | undefined;
    assert.ok(extension, 'Tracewave extension not found');
    const api = await extension.activate();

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
});
