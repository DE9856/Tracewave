import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';
import {
  GraphIndex,
  type NodeFilter,
  type VisibleEdge,
  type VisibleGraph,
  type VisibleNode,
} from '../../shared/graph-view';
import type { MapEdge, MapNode, NodeId } from '../../shared/model';
import type { ActivityMessage, GraphPatchMessage, NodeCount } from '../../shared/protocol';
import { getState, setState } from '../vscode-api';
import { HighlightEngine } from './highlight';
import { buildStyle, labelWidth } from './style';
import { observeTheme, readThemeColors, type ThemeColors } from './theme';

cytoscape.use(fcose);

/** Above this many visible nodes, cheaper rendering and layout settings are used. */
const LARGE_GRAPH = 800;

export interface MapStats {
  files: number;
  functions: number;
  edges: number;
  /** Nodes on the map after filters. */
  shown: number;
}

export interface ThreadInfo {
  thread: number;
  name: string;
  colour: string;
}

/** View options chosen in the toolbar; saved with the webview state. */
export interface ViewOptions {
  heat: boolean;
  ranOnly: boolean;
  /** Folder filter; undefined = all folders. */
  folder: string | undefined;
  legend: boolean;
}

const DEFAULT_VIEW: ViewOptions = { heat: false, ranOnly: false, folder: undefined, legend: true };

export interface ControllerEvents {
  onOpen(node: NodeId): void;
  onToggle(file: NodeId, expanded: boolean): void;
  onStats(stats: MapStats): void;
  onBusy(busy: boolean): void;
  /** Folders available to the folder filter. */
  onFolders(folders: string[]): void;
  /** Threads seen in this run, with their colours. */
  onThreads(threads: ThreadInfo[]): void;
  /** Highest call count of a single node in this run. */
  onHeatMax(max: number): void;
}

/** Saved with the webview's state so a reload or a hidden/shown panel looks the same. */
interface SavedState {
  v: 1;
  signature: string;
  expanded: NodeId[];
  positions: Record<NodeId, [number, number]>;
  zoom: number;
  pan: [number, number];
  view?: Partial<ViewOptions>;
}

function savedView(raw: unknown): ViewOptions {
  const view =
    typeof raw === 'object' && raw !== null ? (raw as { view?: unknown }).view : undefined;
  if (typeof view !== 'object' || view === null) return { ...DEFAULT_VIEW };
  const v = view as Partial<Record<keyof ViewOptions, unknown>>;
  return {
    heat: v.heat === true,
    ranOnly: v.ranOnly === true,
    folder: typeof v.folder === 'string' ? v.folder : undefined,
    legend: v.legend !== false,
  };
}

function isSavedState(value: unknown): value is SavedState {
  if (typeof value !== 'object' || value === null) return false;
  const s = value as Partial<SavedState>;
  return (
    s.v === 1 &&
    typeof s.signature === 'string' &&
    Array.isArray(s.expanded) &&
    typeof s.positions === 'object' &&
    typeof s.zoom === 'number' &&
    Array.isArray(s.pan)
  );
}

/** Cheap identity for a graph, so state saved for another graph is not applied to this one. */
function signatureOf(nodes: readonly MapNode[]): string {
  return `${nodes.length}|${nodes[0]?.id ?? ''}|${nodes[nodes.length - 1]?.id ?? ''}`;
}

function nodeData(n: VisibleNode): Record<string, unknown> {
  const label =
    n.kind === 'file' && n.collapsed && n.childCount > 0 ? `${n.label} · ${n.childCount}` : n.label;
  return {
    id: n.id,
    kind: n.kind,
    label,
    collapsed: n.collapsed,
    w: labelWidth(label),
    ...(n.parent !== undefined ? { parent: n.parent } : {}),
  };
}

function edgeData(e: VisibleEdge): Record<string, unknown> {
  return { id: e.id, source: e.source, target: e.target, weight: e.weight, origin: e.origin };
}

/**
 * Owns Cytoscape: renders the visible part of the graph, expands and collapses files, lays out,
 * applies activity and saves view state. The graph itself never lives in Svelte state.
 */
export class MapController {
  private readonly cy: cytoscape.Core;
  private readonly highlight: HighlightEngine;
  private readonly stopObservingTheme: () => void;
  private index = new GraphIndex({ nodes: [], edges: [] });
  private signature = '';
  private expanded = new Set<NodeId>();
  private layout: cytoscape.Layouts | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private large = false;
  private colors: ThemeColors;
  private viewOptions: ViewOptions = savedView(getState());
  /** Calls per node in this run (0 = was on a stack); its keys are what ran. */
  private readonly heat = new Map<NodeId, number>();
  private heatMax = 0;
  private readonly threads = new Map<number, string>();
  private folders: string[] = [];
  private ranRefreshTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    container: HTMLElement,
    private readonly events: ControllerEvents,
  ) {
    this.colors = readThemeColors();
    this.cy = cytoscape({
      container,
      style: buildStyle(this.colors),
      minZoom: 0.05,
      maxZoom: 3,
      boxSelectionEnabled: false,
      // Pan and zoom from a cached texture; big graphs are too slow to redraw on every frame.
      textureOnViewport: true,
    });
    this.highlight = new HighlightEngine(
      this.cy,
      container,
      (id) => this.index.representative(id, this.expanded),
      () => this.colors,
    );
    this.highlight.setHeat(this.heat, this.viewOptions.heat);

    // Events bubble from functions to their file, so always check the actual target.
    this.cy.on('tap', (event) => {
      const target: unknown = event.target;
      if (target === this.cy) return;
      const ele = event.target as cytoscape.SingularElementReturnValue;
      if (ele.isNode() && ele.data('kind') === 'function') this.events.onOpen(ele.id());
    });
    this.cy.on('dbltap', (event) => {
      const target: unknown = event.target;
      if (target === this.cy) return;
      const ele = event.target as cytoscape.SingularElementReturnValue;
      if (ele.isNode() && ele.data('kind') === 'file') this.toggle(ele.id());
    });
    this.cy.on('dragfree viewport', () => this.saveSoon());

    this.stopObservingTheme = observeTheme(() => this.restyle());
  }

  /** Replaces the whole graph. `defaultExpanded` applies unless saved state matches this graph. */
  reset(nodes: MapNode[], edges: MapEdge[], defaultExpanded: NodeId[]): void {
    this.highlight.clear();
    this.index = new GraphIndex({ nodes, edges });
    this.signature = signatureOf(nodes);
    const raw = getState();
    const saved = isSavedState(raw) && raw.signature === this.signature ? raw : undefined;
    const fileIds = new Set(this.index.files().map((f) => f.id));
    this.expanded = new Set((saved?.expanded ?? defaultExpanded).filter((id) => fileIds.has(id)));

    this.reportFolders();
    const visible = this.index.visible(this.expanded, this.filter());
    this.setLarge(visible.nodes.length > LARGE_GRAPH);
    this.cy.batch(() => {
      this.cy.elements().remove();
      this.cy.add(this.toElements(visible));
    });
    this.reportStats(visible);

    if (saved && this.restorePositions(saved)) {
      this.cy.viewport({ zoom: saved.zoom, pan: { x: saved.pan[0], y: saved.pan[1] } });
    } else {
      this.runLayout({ randomize: true, fit: true, animate: false });
    }
  }

  patch(message: GraphPatchMessage): void {
    for (const id of message.removeEdges ?? []) this.index.removeEdge(id);
    for (const id of message.removeNodes ?? []) this.index.removeNode(id);
    for (const node of message.addNodes ?? []) this.index.addNode(node);
    for (const edge of message.addEdges ?? []) this.index.addEdge(edge);
    this.reportFolders();
    this.refresh(false);
  }

  get view(): ViewOptions {
    return { ...this.viewOptions };
  }

  /** Changes view options; filters re-lay the map out. */
  setView(change: Partial<ViewOptions>): void {
    const before = this.viewOptions;
    this.viewOptions = { ...before, ...change };
    this.highlight.setHeat(this.heat, this.viewOptions.heat);
    if (before.ranOnly !== this.viewOptions.ranOnly || before.folder !== this.viewOptions.folder) {
      this.refresh(true);
    } else {
      this.saveSoon();
    }
  }

  applyActivity(activity: ActivityMessage): void {
    let ranGrew = false;
    let threadsChanged = false;
    for (const stack of activity.stacks) {
      const name = stack.name ?? `Thread ${stack.thread}`;
      if (this.threads.get(stack.thread) !== name) {
        this.threads.set(stack.thread, name);
        threadsChanged = true;
      }
      for (const node of stack.frames) {
        if (!this.heat.has(node)) {
          this.heat.set(node, 0);
          ranGrew = true;
        }
      }
    }
    for (const { node, count } of activity.touched) {
      const before = this.heat.get(node);
      if (before === undefined) ranGrew = true;
      const value = (before ?? 0) + count;
      this.heat.set(node, value);
      if (value > this.heatMax) this.heatMax = value;
    }
    this.highlight.apply(activity);
    if (threadsChanged) this.reportThreads();
    if (activity.touched.length > 0) this.events.onHeatMax(this.heatMax);
    if (ranGrew && this.viewOptions.ranOnly) this.refreshRanSoon();
  }

  /** Replaces the call counts (run start, panel reload, replay seek). */
  resetHeat(counts: readonly NodeCount[]): void {
    this.heat.clear();
    this.heatMax = 0;
    for (const { node, count } of counts) {
      this.heat.set(node, count);
      if (count > this.heatMax) this.heatMax = count;
    }
    this.highlight.redraw();
    this.events.onHeatMax(this.heatMax);
    if (this.viewOptions.ranOnly) this.refreshRanSoon();
  }

  /** A new run: threads get their colours afresh. */
  startRun(): void {
    this.threads.clear();
    this.highlight.threadColours.clear();
    this.reportThreads();
  }

  clearActivity(): void {
    this.highlight.clear();
  }

  toggle(file: NodeId): void {
    const expand = !this.expanded.has(file);
    if (expand) this.expanded.add(file);
    else this.expanded.delete(file);
    this.events.onToggle(file, expand);
    this.refresh(true, file);
  }

  expandAll(): void {
    this.expanded = new Set(this.index.files().map((f) => f.id));
    this.refresh(true);
  }

  collapseAll(): void {
    this.expanded.clear();
    this.refresh(true);
  }

  fit(): void {
    this.cy.animate({ fit: { eles: this.cy.elements(), padding: 30 } }, { duration: 250 });
  }

  relayout(): void {
    this.runLayout({ randomize: true, fit: true, animate: !this.large });
  }

  /** Centres a node, expanding its file first if needed. */
  reveal(id: NodeId): void {
    const node = this.index.get(id);
    if (!node) return;
    if (node.parent !== undefined && !this.expanded.has(node.parent)) {
      this.expanded.add(node.parent);
      this.refresh(true, node.parent);
    }
    const ele = this.cy.getElementById(this.index.representative(id, this.expanded) ?? id);
    if (ele.empty()) return;
    this.cy.elements(':selected').unselect();
    ele.select();
    this.cy.animate(
      { center: { eles: ele }, zoom: Math.max(this.cy.zoom(), 1) },
      { duration: 300 },
    );
  }

  /** Activity frames drawn since the last call (for the fps readout). */
  takeRenderCount(): number {
    return this.highlight.takeDrawCount();
  }

  dispose(): void {
    clearTimeout(this.saveTimer);
    clearTimeout(this.ranRefreshTimer);
    this.layout?.stop();
    this.highlight.dispose();
    this.stopObservingTheme();
    this.cy.destroy();
  }

  // ---- internals ----

  /** Syncs Cytoscape with the visible graph after expand/collapse or a patch. */
  private refresh(relayout: boolean, anchor?: NodeId): void {
    this.highlight.clear();
    const visible = this.index.visible(this.expanded, this.filter());
    const wantedNodes = new Map(visible.nodes.map((n) => [n.id, n]));
    const wantedEdges = new Map(visible.edges.map((e) => [e.id, e]));
    let added = 0;

    this.cy.batch(() => {
      this.cy.edges().forEach((e) => {
        if (!wantedEdges.has(e.id())) e.remove();
      });
      this.cy.nodes().forEach((n) => {
        if (n.inside() && !wantedNodes.has(n.id())) n.remove();
      });
      const newChildren = new Map<NodeId, cytoscape.ElementDefinition[]>();
      for (const n of visible.nodes) {
        const ele = this.cy.getElementById(n.id);
        if (ele.nonempty()) {
          ele.data(nodeData(n));
          continue;
        }
        added++;
        const definition: cytoscape.ElementDefinition = { group: 'nodes', data: nodeData(n) };
        if (n.parent !== undefined) {
          const siblings = newChildren.get(n.parent);
          if (siblings) siblings.push(definition);
          else newChildren.set(n.parent, [definition]);
        } else {
          this.cy.add(definition);
        }
      }
      for (const [parent, children] of newChildren) {
        // Start new functions in a small grid where their file is, so the layout moves little.
        const centre = this.cy.getElementById(parent).position();
        const columns = Math.ceil(Math.sqrt(children.length));
        children.forEach((child, i) => {
          child.position = {
            x: centre.x + ((i % columns) - (columns - 1) / 2) * 110,
            y: centre.y + (Math.floor(i / columns) - (children.length / columns - 1) / 2) * 34,
          };
        });
        this.cy.add(children);
      }
      for (const e of visible.edges) {
        const ele = this.cy.getElementById(e.id);
        if (ele.nonempty()) ele.data('weight', e.weight);
        else this.cy.add({ group: 'edges', data: edgeData(e) });
      }
    });
    this.setLarge(visible.nodes.length > LARGE_GRAPH);
    this.reportStats(visible);
    if (relayout) {
      const fitAll = anchor === undefined;
      this.runLayout({
        randomize: fitAll && added > 0 && this.large,
        fit: fitAll,
        animate: !this.large,
      });
    }
    this.saveSoon();
  }

  private filter(): NodeFilter {
    const { folder, ranOnly } = this.viewOptions;
    const filter: NodeFilter = {};
    if (folder !== undefined && this.folders.includes(folder)) filter.folder = folder;
    if (ranOnly) filter.only = new Set(this.heat.keys());
    return filter;
  }

  /** "Only what ran" shows new nodes as they run, at most about once a second. */
  private refreshRanSoon(): void {
    if (this.ranRefreshTimer !== undefined) return;
    this.ranRefreshTimer = setTimeout(() => {
      this.ranRefreshTimer = undefined;
      this.refresh(true);
    }, 800);
  }

  private reportFolders(): void {
    const folders = this.index.folders();
    if (folders.join('\n') === this.folders.join('\n')) return;
    this.folders = folders;
    this.events.onFolders(folders);
  }

  private reportThreads(): void {
    this.events.onThreads(
      [...this.threads].map(([thread, name]) => ({
        thread,
        name,
        colour: this.colors.threads[this.highlight.threadColours.of(thread)] ?? this.colors.accent,
      })),
    );
  }

  private toElements(visible: VisibleGraph): cytoscape.ElementDefinition[] {
    return [
      ...visible.nodes.map((n): cytoscape.ElementDefinition => ({
        group: 'nodes',
        data: nodeData(n),
      })),
      ...visible.edges.map((e): cytoscape.ElementDefinition => ({
        group: 'edges',
        data: edgeData(e),
      })),
    ];
  }

  private runLayout(options: { randomize: boolean; fit: boolean; animate: boolean }): void {
    this.layout?.stop();
    const count = this.cy.nodes().length;
    if (count === 0) return;
    this.events.onBusy(true);
    const layout = this.cy.layout({
      name: 'fcose',
      // Draft quality is fast but needs a random start; incremental layouts use "default".
      quality: options.randomize && count > 1500 ? 'draft' : 'default',
      randomize: options.randomize,
      animate: options.animate,
      animationDuration: 350,
      fit: options.fit,
      padding: 30,
      nodeDimensionsIncludeLabels: true,
      packComponents: true,
      tile: true,
      nodeRepulsion: () => 6500,
      idealEdgeLength: () => 70,
      edgeElasticity: () => 0.45,
      nestingFactor: 0.1,
      numIter: 2500,
    } as unknown as cytoscape.LayoutOptions);
    layout.one('layoutstop', () => {
      if (this.layout === layout) {
        this.layout = undefined;
        this.events.onBusy(false);
        this.saveSoon();
      }
    });
    this.layout = layout;
    layout.run();
  }

  private restorePositions(saved: SavedState): boolean {
    const leaves = this.cy.nodes().filter((n) => n.isChildless());
    if (leaves.toArray().some((n) => saved.positions[n.id()] === undefined)) return false;
    this.cy.batch(() => {
      leaves.forEach((n) => {
        const p = saved.positions[n.id()];
        if (p) n.position({ x: p[0], y: p[1] });
      });
    });
    return true;
  }

  private saveSoon(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 400);
  }

  private save(): void {
    const positions: Record<NodeId, [number, number]> = {};
    this.cy.nodes().forEach((n) => {
      if (n.isChildless()) {
        const p = n.position();
        positions[n.id()] = [Math.round(p.x), Math.round(p.y)];
      }
    });
    const pan = this.cy.pan();
    const state: SavedState = {
      v: 1,
      signature: this.signature,
      expanded: [...this.expanded],
      positions,
      zoom: this.cy.zoom(),
      pan: [pan.x, pan.y],
      view: this.viewOptions,
    };
    setState(state);
  }

  private setLarge(large: boolean): void {
    this.large = large;
  }

  private restyle(): void {
    this.colors = readThemeColors();
    this.cy.style(buildStyle(this.colors));
    this.reportThreads();
  }

  private reportStats(visible: VisibleGraph): void {
    this.events.onStats({
      files: this.index.files().length,
      functions: visible.nodes.filter((n) => n.kind === 'function').length,
      edges: visible.edges.length,
      shown: visible.nodes.length,
    });
  }
}
