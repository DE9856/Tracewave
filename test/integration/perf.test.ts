import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { TracewaveTestApi } from '../../src/extension';

// Opt-in: renders a ~2,100-node synthetic graph with demo activity in a real VS Code webview and
// reports the render rate (phase 1 target: 50 fps or more). Run with TRACEWAVE_PERF=1.
// Not part of CI: headless runners have no GPU, so the number would mean little there.
const enabled = process.env['TRACEWAVE_PERF'] === '1';

describe('perf', function () {
  this.timeout(120_000);

  (enabled ? it : it.skip)('demo activity on a 2,100-node graph', async () => {
    const extension = vscode.extensions.all.find(
      (e) => (e.packageJSON as { name?: string }).name === 'tracewave',
    ) as vscode.Extension<TracewaveTestApi> | undefined;
    assert.ok(extension);
    const api = await extension.activate();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    api.loadSyntheticGraph(100, 20);
    await new Promise((resolve) => setTimeout(resolve, 15_000)); // panel load + layout
    api.setDemoRunning(true);
    const samples: number[] = [];
    for (let i = 0; i < 8; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const fps = api.renderFps();
      if (fps !== undefined) samples.push(fps);
    }
    api.setDemoRunning(false);
    console.log(`      render fps samples: ${samples.join(', ')}`);
    assert.ok(samples.length > 0, 'webview reported no render rate');
  });
});
