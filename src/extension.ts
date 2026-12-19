import * as vscode from 'vscode';
import { pyBasicGraph, syntheticGraph } from './core/demo';
import type { NodeId } from './shared/model';
import { registerDemoCommands } from './extension/demo-commands';
import { initLog, log } from './extension/log';
import { MapHost, type MapStatus } from './extension/map-host';
import { MapPanel } from './extension/map-panel';

/** Returned from activate() for the integration tests only. Not a public API. */
export interface TracewaveTestApi {
  mapStatus(): MapStatus;
  openNode(id: NodeId): Promise<void>;
  /** Loads a synthetic graph of `files` × `functionsPerFile` (all expanded). */
  loadSyntheticGraph(files: number, functionsPerFile: number): void;
  setDemoRunning(running: boolean): void;
  renderFps(): number | undefined;
}

export function activate(context: vscode.ExtensionContext): TracewaveTestApi {
  initLog(context);
  const host = new MapHost(context.extensionUri);

  // Phase 1: a hardcoded graph of test/fixtures/py-basic. Phase 2 maps the real workspace.
  const demo = pyBasicGraph();
  host.setGraph(
    demo,
    demo.nodes.filter((n) => n.kind === 'file').map((n) => n.id),
  );

  const isDev = context.extensionMode !== vscode.ExtensionMode.Production;
  void vscode.commands.executeCommand('setContext', 'tracewave.dev', isDev);

  context.subscriptions.push(
    { dispose: () => host.dispose() },
    vscode.commands.registerCommand('tracewave.openMap', () => host.show()),
    vscode.window.registerWebviewPanelSerializer(MapPanel.viewType, {
      deserializeWebviewPanel: async (panel) => host.revive(panel),
    }),
  );
  const demoControls = registerDemoCommands(host);
  context.subscriptions.push(demoControls);
  log.info('Tracewave activated');
  return {
    mapStatus: () => host.status,
    openNode: (id) => host.open(id),
    loadSyntheticGraph: (files, functionsPerFile) =>
      demoControls.showGraph(syntheticGraph({ files, functionsPerFile, callsPerFunction: 2 })),
    setDemoRunning: (running) => demoControls.setRunning(running),
    renderFps: () => host.renderFps,
  };
}

export function deactivate(): void {
  // Everything is disposed through context.subscriptions.
}
