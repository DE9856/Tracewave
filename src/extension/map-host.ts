import type * as vscode from 'vscode';
import type { Graph, MapNode, NodeId } from '../shared/model';
import {
  PROTOCOL_VERSION,
  type ActivityMessage,
  type RunMode,
  type WebviewToExt,
} from '../shared/protocol';
import { log } from './log';
import { MapPanel } from './map-panel';
import { openNode } from './open-node';

export type MapStatus = 'closed' | 'loading' | 'connected';

/**
 * Owns what the map shows (graph, run state) independently of the panel, which may be closed,
 * hidden (its webview reloads) or restored after a window reload.
 */
export class MapHost {
  private panel: MapPanel | undefined;
  private connected = false;
  private graph: Graph = { nodes: [], edges: [] };
  private nodesById = new Map<NodeId, MapNode>();
  private expanded: NodeId[] = [];
  private runState: { mode: RunMode; label?: string } = { mode: 'idle' };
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

  /** Replaces the graph. `expanded` is the default for a webview without saved state. */
  setGraph(graph: Graph, expanded: NodeId[]): void {
    this.graph = graph;
    this.nodesById = new Map(graph.nodes.map((n) => [n.id, n]));
    this.expanded = expanded;
    this.sendGraph();
  }

  setRunState(mode: RunMode, label?: string): void {
    this.runState = label === undefined ? { mode } : { mode, label };
    if (this.connected) this.panel?.post({ type: 'run/state', ...this.runState });
  }

  postActivity(activity: Omit<ActivityMessage, 'type'>): void {
    if (this.connected) this.panel?.post({ type: 'activity', ...activity });
  }

  /** Opens the function or file behind a node id in the editor. */
  async open(id: NodeId): Promise<void> {
    const node = this.nodesById.get(id);
    if (!node) {
      log.warn(`open: unknown node ${id}`);
      return;
    }
    const panelColumn = this.panel?.viewColumn;
    await openNode(node, panelColumn);
  }

  dispose(): void {
    this.panel?.dispose();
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
        this.sendGraph();
        this.panel?.post({ type: 'run/state', ...this.runState });
        break;
      case 'open':
        void this.open(message.node);
        break;
      case 'expand':
      case 'collapse':
        // Phase 2 loads a file's functions lazily here; for now the webview has everything.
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
