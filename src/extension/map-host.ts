import type * as vscode from 'vscode';
import { diffGraphs, isEmptyPatch } from '../core/graph-diff';
import { RunRecorder, type RecordedMode, type Recording } from '../core/recording';
import { edgeId, type Graph, type MapEdge, type MapNode, type NodeId } from '../shared/model';
import {
  PROTOCOL_VERSION,
  type ActivityMessage,
  type CompareMessage,
  type ExceptionInfo,
  type HeatResetMessage,
  type MapStatusMessage,
  type ReplayControlMessage,
  type ReplayStateMessage,
  type RunMode,
  type WebviewToExt,
} from '../shared/protocol';
import { log } from './log';
import { MapPanel } from './map-panel';
import { openNode } from './open-node';

export type MapStatus = 'closed' | 'loading' | 'connected';
type MapProgress = Omit<MapStatusMessage, 'type'>;
export type ReplayState = Omit<ReplayStateMessage, 'type'>;

const RECORDED_MODES: ReadonlySet<RunMode> = new Set<RecordedMode>(['live', 'debug', 'demo']);

export interface MapHostOptions {
  /** Whether runs are recorded for replay (read when a run starts). */
  recordRuns(): boolean;
  /** Seconds a running thread's stack may stay unchanged before it is flagged as stuck (0: off). */
  stuckSeconds?(): number;
  /** Seconds in one loop calling nothing new before it is flagged as looping (0: off). */
  loopSeconds?(): number;
}

/**
 * Owns what the map shows (graph, run state, mapping progress) independently of the panel, which
 * may be closed, hidden (its webview reloads) or restored after a restart.
 *
 * The map normally shows the workspace's static graph; dev commands can swap in a demo graph.
 */
export class MapHost {
  private panel: MapPanel | undefined;
  private connected = false;
  private graph: Graph = { nodes: [], edges: [] };
  private nodesById = new Map<NodeId, MapNode>();
  private expanded: NodeId[] = [];
  private source: 'static' | 'demo' | 'replay' = 'static';
  private staticGraph: Graph = { nodes: [], edges: [] };
  private staticExpanded: NodeId[] = [];
  private runState: { mode: RunMode; label?: string } = { mode: 'idle' };
  private mapProgress: MapProgress = { state: 'idle' };
  private pendingReveal: NodeId | undefined;
  private revealed: NodeId | undefined;
  /** "Find in Map" ran before the webview was ready. */
  private pendingFind = false;
  /** The comparison on show, re-sent when the webview reloads. */
  private compare: CompareMessage | undefined;
  /** Calls seen at runtime that the static map lacks; kept across static re-maps. */
  private readonly runtimeEdges = new Map<string, MapEdge>();
  private lastFps: number | undefined;
  /** Calls per node in the current (or last) run; 0 = on a stack but no entry counted. */
  private heat = new Map<NodeId, number>();
  /** Exceptions per node in the current (or last) run. */
  private errors = new Map<NodeId, number>();
  /** The last exception per node in the current (or last) run, when the source knows it. */
  private exceptions = new Map<NodeId, ExceptionInfo>();
  /** Seconds per node in the current (or last) run: total and own. */
  private times = new Map<NodeId, { total: number; own: number }>();
  private recorder: RunRecorder | undefined;
  private recording: Recording | undefined;
  private replayState: ReplayState = {
    active: false,
    available: false,
    t: 0,
    duration: 0,
    playing: false,
    speed: 1,
    label: '',
  };
  private readonly recordingListeners: ((recording: Recording) => void)[] = [];
  private readonly runListeners: (() => void)[] = [];
  private replayHandler: ((message: ReplayControlMessage) => void) | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly options: MapHostOptions = { recordRuns: () => true },
  ) {}

  /** The last recorded run, if any. */
  get lastRecording(): Recording | undefined {
    return this.recording;
  }

  get runMode(): RunMode {
    return this.runState.mode;
  }

  /** Call counts of the current or last run. */
  get heatCounts(): ReadonlyMap<NodeId, number> {
    return this.heat;
  }

  /** Called with each finished recording. */
  onRecording(listener: (recording: Recording) => void): void {
    this.recordingListeners.push(listener);
  }

  /** Called just before a live, debug or demo run starts (e.g. to close a replay). */
  onWillRun(listener: () => void): void {
    this.runListeners.push(listener);
  }

  /** Receives the timeline's controls. */
  setReplayHandler(handler: (message: ReplayControlMessage) => void): void {
    this.replayHandler = handler;
  }

  get status(): MapStatus {
    if (!this.panel) return 'closed';
    return this.connected ? 'connected' : 'loading';
  }

  /** The webview's last reported render rate while something was running. */
  get renderFps(): number | undefined {
    return this.lastFps;
  }

  get currentGraph(): Graph {
    return this.graph;
  }

  get lastRevealed(): NodeId | undefined {
    return this.revealed;
  }

  get mapState(): MapProgress {
    return this.mapProgress;
  }

  show(): void {
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    this.attach(MapPanel.create(this.extensionUri, (m) => this.onMessage(m)));
  }

  revive(webviewPanel: vscode.WebviewPanel): void {
    this.panel?.dispose();
    this.attach(MapPanel.revive(webviewPanel, this.extensionUri, (m) => this.onMessage(m)));
  }

  /**
   * A new static graph from the mapper. The first one replaces the map; later ones are sent as
   * patches so the layout survives edits. Ignored while a demo graph is shown.
   */
  applyStatic(staticGraph: Graph, defaultExpanded: NodeId[]): void {
    const first = this.staticGraph.nodes.length === 0;
    const graph = this.withRuntimeEdges(staticGraph);
    this.staticGraph = graph;
    if (first || this.staticExpanded.length === 0) this.staticExpanded = defaultExpanded;
    if (this.source !== 'static') return;
    if (this.graph.nodes.length === 0) {
      this.replaceGraph(graph, this.staticExpanded);
      return;
    }
    const patch = diffGraphs(this.graph, graph);
    this.setCurrent(graph, this.expanded);
    if (!isEmptyPatch(patch) && this.connected) this.panel?.post({ type: 'graph/patch', ...patch });
  }

  /** Switches back to the workspace map (after a demo graph or a replay). */
  showStatic(): void {
    if (this.source === 'static') return;
    this.source = 'static';
    this.replaceGraph(this.staticGraph, this.staticExpanded);
  }

  /** Shows a recording's map snapshot for replay. */
  showReplay(graph: Graph, expanded: NodeId[]): void {
    this.source = 'replay';
    this.replaceGraph(graph, expanded);
  }

  /** Shows a demo or synthetic graph instead of the workspace map (dev commands). */
  showDemo(graph: Graph, expanded: NodeId[]): void {
    this.source = 'demo';
    this.replaceGraph(graph, expanded);
  }

  /**
   * Adds caller→callee edges seen at runtime where the map has none, so the stack path can be
   * drawn. They show dashed (origin 'runtime').
   */
  addRuntimeEdges(pairs: readonly [NodeId, NodeId][]): void {
    const added: MapEdge[] = [];
    if (pairs.length === 0) return;
    const present = new Set(this.staticGraph.edges.map((e) => e.id));
    const nodes = new Set(this.staticGraph.nodes.map((n) => n.id));
    for (const [from, to] of pairs) {
      const id = edgeId(from, to);
      if (from === to || present.has(id) || this.runtimeEdges.has(id)) continue;
      if (!nodes.has(from) || !nodes.has(to)) continue;
      const edge: MapEdge = { id, from, to, origin: 'runtime' };
      this.runtimeEdges.set(id, edge);
      added.push(edge);
    }
    if (added.length === 0) return;
    this.staticGraph = {
      nodes: this.staticGraph.nodes,
      edges: [...this.staticGraph.edges, ...added],
    };
    if (this.source !== 'static') return;
    this.setCurrent(this.staticGraph, this.expanded);
    if (this.connected) this.panel?.post({ type: 'graph/patch', addEdges: added });
  }

  /** Centres a node if the map is open, without showing or focusing the panel. */
  follow(id: NodeId): void {
    this.revealed = id;
    if (this.connected && this.source === 'static') this.panel?.post({ type: 'reveal', node: id });
  }

  setMapStatus(progress: MapProgress): void {
    this.mapProgress = progress;
    if (this.connected) this.panel?.post({ type: 'map/status', ...progress });
  }

  setRunState(mode: RunMode, label?: string): void {
    const previous = this.runState.mode;
    if (previous === 'idle' && RECORDED_MODES.has(mode)) this.startRun(mode, label ?? mode);
    if (mode === 'idle' && previous !== 'idle') this.finishRun();
    this.runState = label === undefined ? { mode } : { mode, label };
    if (this.connected) this.panel?.post({ type: 'run/state', ...this.runState });
  }

  postActivity(activity: Omit<ActivityMessage, 'type'>): void {
    for (const stack of activity.stacks) {
      for (const node of stack.frames) if (!this.heat.has(node)) this.heat.set(node, 0);
    }
    for (const { node, count } of activity.touched) {
      this.heat.set(node, (this.heat.get(node) ?? 0) + count);
    }
    for (const { node, count } of activity.errors ?? []) {
      this.errors.set(node, (this.errors.get(node) ?? 0) + count);
    }
    for (const info of activity.exceptions ?? []) this.exceptions.set(info.node, info);
    for (const { node, total, own } of activity.time ?? []) {
      const t = this.times.get(node) ?? { total: 0, own: 0 };
      t.total += total;
      t.own += own;
      this.times.set(node, t);
    }
    this.recorder?.add(performance.now(), activity.stacks, activity.touched, {
      ...(activity.errors ? { errors: activity.errors } : {}),
      ...(activity.exceptions ? { exceptions: activity.exceptions } : {}),
      ...(activity.time ? { time: activity.time } : {}),
    });
    if (this.connected) this.panel?.post({ type: 'activity', ...activity });
  }

  /** Replaces the run's totals: calls, exceptions and time (a replay seeking, or restoring). */
  resetTotals(totals: RunTotals): void {
    this.heat = new Map(totals.counts.map((c) => [c.node, c.count]));
    this.errors = new Map((totals.errors ?? []).map((c) => [c.node, c.count]));
    this.exceptions = new Map((totals.exceptions ?? []).map((info) => [info.node, info]));
    this.times = new Map((totals.time ?? []).map((t) => [t.node, { total: t.total, own: t.own }]));
    if (this.connected) this.panel?.post(this.heatMessage());
  }

  /** A copy of the run's totals so far (see resetTotals). */
  totals(): RunTotals {
    const message: Partial<HeatResetMessage> = this.heatMessage();
    delete message.type;
    return message as RunTotals;
  }

  setReplayState(state: Partial<ReplayState>): void {
    this.replayState = { ...this.replayState, ...state };
    if (this.connected) this.panel?.post({ type: 'replay/state', ...this.replayState });
  }

  /** Shows the map and centres a node, once the webview is ready. */
  reveal(id: NodeId): void {
    this.revealed = id;
    this.show();
    if (this.connected) this.panel?.post({ type: 'reveal', node: id });
    else this.pendingReveal = id;
  }

  /** Shows (or ends, with `active` false) a comparison of two runs on the map. */
  postCompare(message: CompareMessage): void {
    this.compare = message.active ? message : undefined;
    if (this.connected) this.panel?.post(message);
  }

  /** Shows the map with its search box open. */
  find(): void {
    this.show();
    if (this.connected) this.panel?.post({ type: 'find' });
    else this.pendingFind = true;
  }

  /** Opens the function or file behind a node id in the editor. */
  /** Opens a node in the editor, at `line` (0-based) or else at its first line. */
  async open(id: NodeId, line?: number): Promise<void> {
    const node = this.nodesById.get(id);
    if (!node) {
      log.warn(`open: unknown node ${id}`);
      return;
    }
    await openNode(node, this.panel?.viewColumn, line);
  }

  /** Sends the webview its settings again (after a configuration change). */
  postSettings(): void {
    if (!this.connected) return;
    const stuckSeconds = this.options.stuckSeconds?.() ?? 3;
    const loopSeconds = this.options.loopSeconds?.() ?? 10;
    this.panel?.post({
      type: 'init',
      protocol: PROTOCOL_VERSION,
      settings: { stuckSeconds, loopSeconds },
    });
  }

  dispose(): void {
    this.panel?.dispose();
  }

  private startRun(mode: RunMode, label: string): void {
    for (const listener of this.runListeners) listener();
    this.resetTotals({ counts: [] });
    this.recorder = this.options.recordRuns()
      ? new RunRecorder(
          { created: new Date().toISOString(), mode: mode as RecordedMode, label },
          performance.now(),
        )
      : undefined;
  }

  private finishRun(): void {
    const recorder = this.recorder;
    this.recorder = undefined;
    // Runs that never showed anything (e.g. a debug session that never paused) aren't kept.
    if (!recorder || recorder.frameCount === 0) return;
    // The map as it is now: it includes the calls first seen during the run.
    this.recording = recorder.finish(performance.now(), this.graph, this.expanded);
    if (this.recording.truncated) {
      log.warn('The recording reached its size limit; the rest of the run was not recorded.');
    }
    this.setReplayState({ available: true });
    for (const listener of this.recordingListeners) listener(this.recording);
  }

  private heatMessage(): HeatResetMessage {
    return {
      type: 'heat/reset',
      counts: [...this.heat].map(([node, count]) => ({ node, count })),
      errors: [...this.errors].map(([node, count]) => ({ node, count })),
      exceptions: [...this.exceptions.values()],
      time: [...this.times].map(([node, t]) => ({ node, total: t.total, own: t.own })),
    };
  }

  private withRuntimeEdges(graph: Graph): Graph {
    if (this.runtimeEdges.size === 0) return graph;
    const ids = new Set(graph.nodes.map((n) => n.id));
    const present = new Set(graph.edges.map((e) => e.id));
    const extra = [...this.runtimeEdges.values()].filter(
      (e) => !present.has(e.id) && ids.has(e.from) && ids.has(e.to),
    );
    return extra.length === 0 ? graph : { nodes: graph.nodes, edges: [...graph.edges, ...extra] };
  }

  private replaceGraph(graph: Graph, expanded: NodeId[]): void {
    this.setCurrent(graph, expanded);
    this.sendGraph();
  }

  private setCurrent(graph: Graph, expanded: NodeId[]): void {
    this.graph = graph;
    this.nodesById = new Map(graph.nodes.map((n) => [n.id, n]));
    this.expanded = expanded;
  }

  private attach(panel: MapPanel): void {
    this.panel = panel;
    this.connected = false;
    panel.onDidDispose(() => {
      if (this.panel === panel) {
        this.panel = undefined;
        this.connected = false;
      }
    });
  }

  private sendGraph(): void {
    if (!this.connected || !this.panel) return;
    this.panel.post({
      type: 'graph/reset',
      nodes: this.graph.nodes,
      edges: this.graph.edges,
      expanded: this.expanded,
    });
  }

  private onMessage(message: WebviewToExt): void {
    switch (message.type) {
      case 'ready':
        // Sent on every webview (re)load, e.g. after the panel was hidden and shown again.
        if (message.protocol !== PROTOCOL_VERSION) {
          log.warn(`Webview protocol ${message.protocol} != extension ${PROTOCOL_VERSION}`);
        }
        this.connected = true;
        this.postSettings();
        this.panel?.post({ type: 'map/status', ...this.mapProgress });
        this.sendGraph();
        this.panel?.post({ type: 'run/state', ...this.runState });
        this.panel?.post(this.heatMessage());
        this.panel?.post({ type: 'replay/state', ...this.replayState });
        if (this.pendingReveal !== undefined) {
          this.panel?.post({ type: 'reveal', node: this.pendingReveal });
          this.pendingReveal = undefined;
        }
        if (this.compare) this.panel?.post(this.compare);
        if (this.pendingFind) {
          this.panel?.post({ type: 'find' });
          this.pendingFind = false;
        }
        break;
      case 'open':
        void this.open(message.node, message.line);
        break;
      case 'expand':
      case 'collapse':
        log.debug(`${message.type} ${message.file}`);
        break;
      case 'perf':
        this.lastFps = message.fps;
        break;
      case 'log':
        log[message.level](`[webview] ${message.msg}`);
        break;
      default:
        this.replayHandler?.(message);
        break;
    }
  }
}

/** Calls, exceptions and time of a run: a `heat/reset` message without its type. */
export type RunTotals = Omit<HeatResetMessage, 'type'>;
