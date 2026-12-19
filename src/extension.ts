import * as vscode from 'vscode';
import { pyBasicGraph, syntheticGraph } from './core/demo';
import type { Recording } from './core/recording';
import type { Graph, NodeId } from './shared/model';
import type { MapStatusMessage, ThreadStack } from './shared/protocol';
import { readMapSettings } from './extension/config';
import { DebugTracker } from './extension/debug-tracker';
import { registerDemoCommands } from './extension/demo-commands';
import { LiveController, type LiveResult } from './extension/live/live-controller';
import { initLog, log } from './extension/log';
import { MapCache } from './extension/map-cache';
import { MapHost, type MapStatus } from './extension/map-host';
import { MapPanel } from './extension/map-panel';
import { PythonMapper } from './extension/python-mapper';
import { ReplayController } from './extension/replay-controller';
import { StaticMapper } from './extension/static-mapper';

/** Returned from activate() for the integration tests only. Not a public API. */
export interface TracewaveTestApi {
  mapStatus(): MapStatus;
  openNode(id: NodeId): Promise<void>;
  /** Loads a synthetic graph of `files` × `functionsPerFile` (all expanded). */
  loadSyntheticGraph(files: number, functionsPerFile: number): void;
  setDemoRunning(running: boolean): void;
  /** Shows the hardcoded graph of test/fixtures/py-basic. */
  loadPyBasicDemo(): void;
  renderFps(): number | undefined;
  /** The workspace's static graph, after the current crawl finishes. */
  staticGraph(): Promise<Graph>;
  /** Re-maps every file, ignoring the cache. */
  refresh(): Promise<void>;
  mapState(): Omit<MapStatusMessage, 'type'>;
  /** The node most recently passed to the map's reveal. */
  lastRevealed(): NodeId | undefined;
  /** Stacks (node ids, top first) most recently sent by debug mode. */
  debugStacks(): ThreadStack[];
  /** Runs a Python file live with the given interpreter and resolves when it exits. */
  runLive(file: vscode.Uri, python: string): Promise<LiveResult | undefined>;
  lastRecording(): Recording | undefined;
  /** Writes the last recording to `file`, opens it and replays it to the end at `speed`. */
  saveAndReplay(file: vscode.Uri, speed: number): Promise<Recording | undefined>;
  /** Call counts on the map now (heatmap). */
  heatCounts(): Record<NodeId, number>;
  closeReplay(): void;
  /** Compares two recordings on the map; resolves to the number of changed functions. */
  compare(before: Recording, after: Recording): Promise<number | undefined>;
  closeCompare(): void;
}

export function activate(context: vscode.ExtensionContext): TracewaveTestApi {
  initLog(context);
  const host = new MapHost(context.extensionUri, {
    recordRuns: () =>
      vscode.workspace.getConfiguration('tracewave').get<boolean>('recordRuns', true),
    stuckSeconds: () =>
      vscode.workspace.getConfiguration('tracewave').get<number>('stuckSeconds', 3),
    loopSeconds: () =>
      vscode.workspace.getConfiguration('tracewave').get<number>('loopSeconds', 10),
  });
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration('tracewave.stuckSeconds') ||
        event.affectsConfiguration('tracewave.loopSeconds')
      ) {
        host.postSettings();
      }
    }),
  );
  const replay = new ReplayController(host);
  context.subscriptions.push(replay);

  const isDev = context.extensionMode !== vscode.ExtensionMode.Production;
  void vscode.commands.executeCommand('setContext', 'tracewave.dev', isDev);

  // Phase 2 maps the first workspace folder (multi-root support can come later).
  const folder = vscode.workspace.workspaceFolders?.[0];
  let staticGraph: Graph = { nodes: [], edges: [] };
  let mapper: StaticMapper | undefined;
  const cache = new MapCache(context.storageUri);
  context.subscriptions.push({ dispose: () => cache.dispose() });

  if (folder) {
    const pythonMapper = new PythonMapper(context.extensionUri, folder);
    mapper = new StaticMapper(
      folder.uri,
      cache,
      {
        onGraph: (graph) => {
          staticGraph = graph;
          const functions = graph.nodes.filter((n) => n.kind === 'function').length;
          // Small projects open fully expanded; large ones at file level, expanded on demand.
          const expanded =
            functions <= readMapSettings(folder.uri).expandAllBelow
              ? graph.nodes.filter((n) => n.kind === 'file').map((n) => n.id)
              : [];
          host.applyStatic(graph, expanded);
        },
        onStatus: (status) => host.setMapStatus(status),
      },
      [
        // Python files are mapped with the bundled stdlib mapper when no language server answers.
        { ext: '.py', map: (paths) => pythonMapper.map(paths) },
      ],
    );
    context.subscriptions.push(mapper);
    void mapper.mapAll();
  } else {
    host.setMapStatus({ state: 'no-folder' });
  }

  const debugTracker = new DebugTracker(host, () =>
    mapper ? (uri, line) => mapper?.nodeAt(uri, line) : undefined,
  );
  context.subscriptions.push(debugTracker);

  const live = new LiveController(context.extensionUri, host, (uri) =>
    mapper ? mapper.relative(uri) : undefined,
  );
  context.subscriptions.push(
    live,
    vscode.commands.registerCommand('tracewave.runLive', (uri?: unknown) =>
      live.run(uri instanceof vscode.Uri ? uri : undefined),
    ),
    vscode.commands.registerCommand('tracewave.stopLive', () => live.stop()),
    vscode.commands.registerCommand('tracewave.replayLastRun', () => replay.replayLast()),
    vscode.commands.registerCommand('tracewave.saveRecording', () => replay.save()),
    vscode.commands.registerCommand('tracewave.openRecording', (uri?: unknown) =>
      replay.open(uri instanceof vscode.Uri ? uri : undefined),
    ),
    vscode.commands.registerCommand('tracewave.closeReplay', () => replay.close()),
    vscode.commands.registerCommand('tracewave.compareRecordings', () => replay.compare()),
    vscode.commands.registerCommand('tracewave.closeCompare', () => replay.closeCompare()),
  );

  const revealInMap = (uri?: vscode.Uri): void => {
    const editor = vscode.window.activeTextEditor;
    const target = uri ?? editor?.document.uri;
    if (!target || !mapper) return;
    const line =
      editor && editor.document.uri.toString() === target.toString()
        ? editor.selection.active.line
        : 0;
    const id = mapper.nodeAt(target, line);
    if (id === undefined) {
      void vscode.window.showInformationMessage('Tracewave: this file is not on the map.');
      return;
    }
    replay.close();
    host.showStatic();
    host.reveal(id);
  };

  context.subscriptions.push(
    { dispose: () => host.dispose() },
    vscode.commands.registerCommand('tracewave.openMap', () => host.show()),
    vscode.commands.registerCommand('tracewave.refreshMap', () => {
      if (!mapper) {
        void vscode.window.showInformationMessage('Tracewave: open a folder to map it.');
        return;
      }
      host.show();
      void mapper.mapAll(true);
    }),
    vscode.commands.registerCommand('tracewave.revealInMap', (uri?: unknown) =>
      revealInMap(uri instanceof vscode.Uri ? uri : undefined),
    ),
    vscode.commands.registerCommand('tracewave.findInMap', () => host.find()),
    vscode.window.registerWebviewPanelSerializer(MapPanel.viewType, {
      deserializeWebviewPanel: async (panel) => host.revive(panel),
    }),
  );
  const demoControls = registerDemoCommands(host);
  context.subscriptions.push(demoControls);
  log.info(`Tracewave activated${folder ? ` for ${folder.uri.fsPath}` : ' (no folder open)'}`);
  return {
    mapStatus: () => host.status,
    openNode: (id) => host.open(id),
    loadSyntheticGraph: (files, functionsPerFile) =>
      demoControls.showGraph(syntheticGraph({ files, functionsPerFile, callsPerFunction: 2 })),
    setDemoRunning: (running) => demoControls.setRunning(running),
    loadPyBasicDemo: () => demoControls.showGraph(pyBasicGraph()),
    renderFps: () => host.renderFps,
    staticGraph: async () => {
      await mapper?.whenIdle();
      return staticGraph;
    },
    refresh: async () => {
      await mapper?.mapAll(true);
      await mapper?.whenIdle();
    },
    mapState: () => host.mapState,
    lastRevealed: () => host.lastRevealed,
    debugStacks: () => debugTracker.stacks,
    runLive: (file, python) => live.run(file, { command: python, args: [] }),
    lastRecording: () => host.lastRecording,
    saveAndReplay: async (file, speed) => {
      const recording = host.lastRecording;
      if (!recording) return undefined;
      await replay.writeTo(file, recording);
      const opened = await replay.open(file);
      replay.play(speed);
      await replay.whenEnded();
      return opened;
    },
    heatCounts: () => Object.fromEntries(host.heatCounts),
    closeReplay: () => replay.close(),
    compare: (before, after) =>
      replay.compare({ recording: before, label: 'before' }, { recording: after, label: 'after' }),
    closeCompare: () => replay.closeCompare(),
  };
}

export function deactivate(): void {
  // Everything is disposed through context.subscriptions.
}
