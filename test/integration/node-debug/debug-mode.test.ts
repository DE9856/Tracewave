import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { TracewaveTestApi } from '../../../src/extension';
import { activate } from '../helpers';

// Workspace: test/fixtures/node-debug, debugged with VS Code's built-in JavaScript debugger.
describe('debug mode (node-debug)', function () {
  this.timeout(120_000);

  const stack = (api: TracewaveTestApi): string => (api.debugStacks()[0]?.frames ?? []).join(' < ');
  /** The stack starts with `frames` (VS Code fetches the top frame first, the rest later). */
  const startsWith = (api: TracewaveTestApi, ...frames: string[]): boolean =>
    `${stack(api)} < `.startsWith(`${frames.join(' < ')} < `);

  async function until(
    api: TracewaveTestApi,
    what: string,
    check: () => boolean,
    ms = 30_000,
  ): Promise<void> {
    const deadline = Date.now() + ms;
    while (!check()) {
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for ${what}; stack: ${stack(api) || '(none)'}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  after(async () => {
    await vscode.debug.stopDebugging();
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
  });

  it('follows the stack through a breakpoint and two steps in, then clears it', async () => {
    const api = await activate();
    const graph = await api.staticGraph();
    assert.ok(
      graph.nodes.some((n) => n.id === 'lib/money.js::round'),
      `static map is missing round(): ${graph.nodes.map((n) => n.id).join(', ')}`,
    );
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder);
    const main = vscode.Uri.joinPath(folder.uri, 'main.js');
    vscode.debug.addBreakpoints([
      new vscode.SourceBreakpoint(new vscode.Location(main, new vscode.Position(4, 0))),
    ]);
    const started = await vscode.debug.startDebugging(folder, {
      type: 'node',
      request: 'launch',
      name: 'Tracewave test',
      program: '${workspaceFolder}/main.js',
      console: 'internalConsole',
    });
    assert.ok(started, 'debugging did not start');

    await until(api, 'the breakpoint in main()', () => startsWith(api, 'main.js::main'));
    await vscode.commands.executeCommand('workbench.action.debug.stepInto');
    await until(api, 'total()', () => startsWith(api, 'lib/cart.js::total', 'main.js::main'));
    await vscode.commands.executeCommand('workbench.action.debug.stepInto');
    await until(api, 'round()', () =>
      startsWith(api, 'lib/money.js::round', 'lib/cart.js::total', 'main.js::main'),
    );
    // These calls are on the static map, so no runtime edge was needed for them.
    assert.ok(
      !(await api.staticGraph()).edges.some(
        (e) => e.origin === 'runtime' && e.to === 'lib/money.js::round',
      ),
    );

    await vscode.commands.executeCommand('workbench.action.debug.continue');
    await until(api, 'the stack to clear', () => api.debugStacks().length === 0);
  });
});
