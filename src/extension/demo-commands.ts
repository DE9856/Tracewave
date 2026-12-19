import * as vscode from 'vscode';
import { DemoWalker, pyBasicGraph, syntheticGraph } from '../core/demo';
import type { Graph } from '../shared/model';
import type { MapHost } from './map-host';

const FRAME_MS = 33; // ~30 activity messages a second, like the real sources

export interface DemoControls extends vscode.Disposable {
  showGraph(graph: Graph): void;
  setRunning(running: boolean): void;
}

/** Development-only commands: fake activity and big synthetic graphs (phase 1 checks). */
export function registerDemoCommands(host: MapHost): DemoControls {
  let timer: ReturnType<typeof setInterval> | undefined;

  const stop = (): void => {
    if (timer === undefined) return;
    clearInterval(timer);
    timer = undefined;
    host.postActivity({ t: Date.now() / 1000, stacks: [], touched: [] });
    host.setRunState('idle');
  };

  const start = (): void => {
    const walker = new DemoWalker(host.currentGraph, { threads: 1 });
    if (walker.isEmpty) {
      void vscode.window.showWarningMessage('Tracewave: the current graph has no calls to walk.');
      return;
    }
    host.setRunState('demo', 'Demo activity');
    timer = setInterval(() => {
      host.postActivity({ t: Date.now() / 1000, ...walker.tick() });
    }, FRAME_MS);
  };

  const showGraph = (graph: Graph): void => {
    const running = timer !== undefined;
    stop();
    const files = graph.nodes.filter((n) => n.kind === 'file').map((n) => n.id);
    host.showDemo(graph, files);
    host.show();
    if (running) start();
  };

  const commands = vscode.Disposable.from(
    vscode.commands.registerCommand('tracewave.dev.demoActivity', () => {
      if (timer !== undefined) {
        stop();
        return;
      }
      host.show();
      start();
    }),
    vscode.commands.registerCommand('tracewave.dev.syntheticGraph', async () => {
      const choices: { label: string; description: string; graph?: () => Graph }[] = [
        { label: 'Workspace map', description: 'Back to the static map of this workspace' },
        { label: 'py-basic demo', description: '4 files, 12 functions', graph: pyBasicGraph },
        {
          label: 'Medium',
          description: '40 files × 10 functions ≈ 440 nodes',
          graph: () => syntheticGraph({ files: 40, functionsPerFile: 10, callsPerFunction: 2 }),
        },
        {
          label: 'Large',
          description: '100 files × 20 functions ≈ 2,100 nodes (phase 1 performance check)',
          graph: () => syntheticGraph({ files: 100, functionsPerFile: 20, callsPerFunction: 2 }),
        },
        {
          label: 'Huge',
          description: '250 files × 20 functions ≈ 5,250 nodes',
          graph: () => syntheticGraph({ files: 250, functionsPerFile: 20, callsPerFunction: 2 }),
        },
      ];
      const pick = await vscode.window.showQuickPick(choices, {
        title: 'Tracewave: load a graph',
      });
      if (!pick) return;
      if (pick.graph) {
        showGraph(pick.graph());
      } else {
        host.showStatic();
        host.show();
      }
    }),
    { dispose: stop },
  );

  return {
    showGraph,
    setRunning: (running) => {
      if (running && timer === undefined) {
        host.show();
        start();
      } else if (!running) {
        stop();
      }
    },
    dispose: () => commands.dispose(),
  };
}
