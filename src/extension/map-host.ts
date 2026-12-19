import type * as vscode from 'vscode';
import { diffGraphs, isEmptyPatch } from '../core/graph-diff';
import { edgeId, type Graph, type MapEdge, type MapNode, type NodeId } from '../shared/model';
import {
  PROTOCOL_VERSION,
  type ActivityMessage,
  type MapStatusMessage,
  type RunMode,
  type WebviewToExt,
} from '../shared/protocol';
import { log } from './log';
import { MapPanel } from './map-panel';
import { openNode } from './open-node';

export type MapStatus = 'closed' | 'loading' | 'connected';
type MapProgress = Omit<MapStatusMessage, 'type'>;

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
  private source: 'static' | 'demo' = 'static';
  private staticGraph: Graph = { nodes: [], edges: [] };
  private staticExpanded: NodeId[] = [];
  private runState: { mode: RunMode; label?: string } = { mode: 'idle' };
  private mapProgress: MapProgress = { state: 'idle' };
  private pendingReveal: NodeId | undefined;
  private revealed: NodeId | undefined;
  /** Calls seen at runtime that the static map lacks; kept across static re-maps. */
  private readonly runtimeEdges = new Map<string, MapEdge>();
  private lastFps: number | undefined;

  constructor(private readonly extensionUri: vscode.Uri) {}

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

  /** Switches back to the workspace map (after a demo graph). */
  showStatic(): void {
    this.source = 'static';
    this.replaceGraph(this.staticGraph, this.staticExpanded);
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
    this.runState = label === undefined ? { mode } : { mode, label };
    if (this.connected) this.panel?.post({ type: 'run/state', ...this.runState });
  }

  postActivity(activity: Omit<ActivityMessage, 'type'>): void {
    if (this.connected) this.panel?.post({ type: 'activity', ...activity });
  }

  /** Shows the map and centres a node, once the webview is ready. */
  reveal(id: NodeId): void {
    this.revealed = id;
    this.show();
    if (this.connected) this.panel?.post({ type: 'reveal', node: id });
    else this.pendingReveal = id;
  }

  /** Opens the function or file behind a node id in the editor. */
  async open(id: NodeId): Promise<void> {
    const node = this.nodesById.get(id);
    if (!node) {
      log.warn(`open: unknown node ${id}`);
      return;
    }
    await openNode(node, this.panel?.viewColumn);
  }

  dispose(): void {
    this.panel?.dispose();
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
        this.panel?.post({ type: 'init', protocol: PROTOCOL_VERSION, settings: {} });
        this.panel?.post({ type: 'map/status', ...this.mapProgress });
        this.sendGraph();
        this.panel?.post({ type: 'run/state', ...this.runState });
        if (this.pendingReveal !== undefined) {
          this.panel?.post({ type: 'reveal', node: this.pendingReveal });
          this.pendingReveal = undefined;
        }
        break;
      case 'open':
        void this.open(message.node);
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
    }
  }
}
