import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { Graph } from '../../../src/shared/model';
import { activate } from '../helpers';

// Workspace: test/fixtures/ts-basic, mapped with VS Code's built-in TypeScript language server.
describe('static map (ts-basic)', function () {
  this.timeout(90_000);

  const summary = (graph: Graph) => ({
    nodes: graph.nodes.map((n) => `${n.id}${n.range ? ` [${n.range.join(',')}]` : ''}`).sort(),
    edges: graph.edges.map((e) => e.id).sort(),
  });

  it('maps files, functions and calls', async () => {
    const api = await activate();
    await api.refresh(); // ignore what earlier runs cached in the test profile
    const graph = await api.staticGraph();
    assert.deepEqual(summary(graph), {
      nodes: [
        'src/greet.ts',
        'src/greet.ts::greet [0,2]',
        'src/greet.ts::shout [4,6]',
        'src/main.ts',
        'src/main.ts::main [2,7]',
      ],
      edges: ['src/main.ts::main->src/greet.ts::greet', 'src/main.ts::main->src/greet.ts::shout'],
    });
    assert.equal(api.mapState().state, 'idle');
  });

  it('re-maps a file when it is created and drops it when deleted', async () => {
    const api = await activate();
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder);
    const extra = vscode.Uri.joinPath(folder.uri, 'src', 'extra.ts');
    const hasExtra = async (): Promise<boolean> =>
      (await api.staticGraph()).edges.some(
        (e) => e.id === 'src/extra.ts::cheer->src/greet.ts::greet',
      );
    const until = async (want: boolean): Promise<void> => {
      const deadline = Date.now() + 30_000;
      while ((await hasExtra()) !== want) {
        if (Date.now() > deadline) throw new Error(`extra.ts edge never became ${want}`);
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    };
    try {
      await vscode.workspace.fs.writeFile(
        extra,
        new TextEncoder().encode(
          "import { greet } from './greet';\n\nexport function cheer(): string {\n  return greet('team');\n}\n",
        ),
      );
      await until(true);
    } finally {
      await vscode.workspace.fs.delete(extra, { useTrash: false });
    }
    await until(false);
  });

  it('reveals the function under the cursor', async () => {
    const api = await activate();
    await api.staticGraph();
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder);
    const doc = await vscode.workspace.openTextDocument(
      vscode.Uri.joinPath(folder.uri, 'src', 'greet.ts'),
    );
    const editor = await vscode.window.showTextDocument(doc);
    editor.selection = new vscode.Selection(5, 2, 5, 2);
    await vscode.commands.executeCommand('tracewave.revealInMap');
    assert.equal(api.lastRevealed(), 'src/greet.ts::shout');
  });
});
