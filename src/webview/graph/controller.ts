import cytoscape from 'cytoscape';
import {
  GraphIndex,
  type NodeFilter,
  type VisibleEdge,
  type VisibleGraph,
  type VisibleNode,
} from '../../shared/graph-view';
import type { MapEdge, MapNode, NodeId } from '../../shared/model';
import { searchNodes, type SearchHit } from '../../shared/search';
import {
  chipLabel,
  layoutBoard,
  METRICS,
  type Placed,
  type Point,
} from '../../shared/module-layout';
import type {
  ActivityMessage,
  ExceptionInfo,
  GraphPatchMessage,
  NodeCount,
  NodeTime,
  CompareChange,
} from '../../shared/protocol';
import { changeMark, type ChangeMark } from '../../shared/activity-view';
import { getState, setState } from '../vscode-api';
import { HighlightEngine } from './highlight';
import { buildStyle, measureText } from './style';
import { observeTheme, readThemeColors, type ThemeColors } from './theme';
import { StallDetector, type Stall } from '../../shared/stall-detector';
import { Minimap } from './minimap';
import { ModuleUnderlay } from './underlay';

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
  /** What the heatmap and chip counters show: calls, or own time (live runs). */
  heatBy: 'calls' | 'time';
  ranOnly: boolean;
  /** Folder filter; undefined = all folders. */
  folder: string | undefined;
  legend: boolean;
}

const DEFAULT_VIEW: ViewOptions = {
  heat: false,
  heatBy: 'calls',
  ranOnly: false,
  folder: undefined,
  legend: false,
};

/** A function and the time spent in it, for the slowest list. */
export interface TimedNode {
  id: NodeId;
  name: string;
  file: string;
  calls: number;
  total: number;
  own: number;
}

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
  /** Exceptions seen in this run, all nodes together. */
  onErrors(total: number): void;
  /** The node under the pointer (for the tooltip), or undefined. */
  onHover(info: HoverInfo | undefined): void;
  /** Threads that look stuck right now (empty when none). */
  onStuck(stalls: StuckInfo[]): void;
}

export interface StuckInfo extends Stall {
  name: string;
  /** Workspace-relative file of the node. */
  file: string;
}

export interface HoverInfo {
  id: NodeId;
  name: string;
  file: string;
  kind: 'file' | 'function';
  calls: number;
  errors: number;
  /** The last exception that left this function, when known. */
  exception?: { type: string; message: string };
  /** Seconds in this function (live runs): with and without its callees. */
  time?: { total: number; own: number };
  /** Rendered box of the node, in container pixels. */
  box: { x1: number; y1: number; x2: number; y2: number };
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
    heatBy: v.heatBy === 'time' ? 'time' : 'calls',
    ranOnly: v.ranOnly === true,
    folder: typeof v.folder === 'string' ? v.folder : undefined,
    legend: v.legend === true,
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

function displayLabel(n: VisibleNode): string {
  if (n.kind === 'function') return chipLabel(n.label);
  return n.collapsed && n.childCount > 0 ? `${n.label}  ${n.childCount} fn` : n.label;
}

function nodeData(n: VisibleNode): Record<string, unknown> {
  return {
    id: n.id,
    kind: n.kind,
    name: n.label,
    label: displayLabel(n),
    // The compound's label is invisible; it only reserves room for the header strip.
    slabel: '.',
    collapsed: n.collapsed,
    w: METRICS.minChip,
    tx: 0,
    ...(n.parent !== undefined ? { parent: n.parent } : {}),
  };
}

function edgeData(e: VisibleEdge, intra: boolean): cytoscape.ElementDefinition {
  return {
    group: 'edges',
    data: {
      id: e.id,
      source: e.source,
      target: e.target,
      weight: e.weight,
      origin: e.origin,
      cpd: 0,
      sd: [],
      sw: [],
    },
    classes: intra ? 'intra' : '',
  };
}

/**
 * Owns Cytoscape: renders the visible part of the graph, expands and collapses files, lays out,
 * applies activity and saves view state. The graph itself never lives in Svelte state.
 */
export class MapController {
  private readonly cy: cytoscape.Core;
  private readonly highlight: HighlightEngine;
  private readonly underlay: ModuleUnderlay;
  private minimap: Minimap | undefined;
  private readonly stopObservingTheme: () => void;
  private index = new GraphIndex({ nodes: [], edges: [] });
  private signature = '';
  private expanded = new Set<NodeId>();
  private layout: cytoscape.Layouts | undefined;
  /** False when positions came from saved state (the user may have moved nodes). */
  private laidOut = false;
  /** Exceptions per node in this run. */
  private readonly errors = new Map<NodeId, number>();
  private readonly exceptions = new Map<NodeId, ExceptionInfo>();
  private readonly times = new Map<NodeId, { total: number; own: number }>();
  /** Own time in microseconds, for the highlight engine's heat scale. */
  private readonly ownMicros = new Map<NodeId, number>();
  private readonly stalls = new StallDetector();
  private stallTimer: ReturnType<typeof setInterval> | undefined;
  private stuckMs = 0;
  private loopMs = 0;
  private stuckShown = false;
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
    this.highlight.setErrors(this.errors);
    this.highlight.setExceptions(this.exceptions);
    this.highlight.setTimes(this.ownMicros, this.viewOptions.heatBy === 'time');
    this.underlay = new ModuleUnderlay(
      this.cy,
      container,
      () => this.colors,
      () => this.heat,
    );

    // Events bubble from functions to their file, so always check the actual target.
    this.cy.on('tap', (event) => {
      const target: unknown = event.target;
      if (target === this.cy) return;
      const ele = event.target as cytoscape.SingularElementReturnValue;
      if (ele.isNode() && ele.data('kind') === 'function') {
        const p = event.renderedPosition;
        this.highlight.ripple(p.x, p.y);
        this.events.onOpen(ele.id());
      }
    });
    this.cy.on('mouseover', 'node', (event) => {
      const ele = event.target as cytoscape.NodeSingular;
      this.hover(ele);
    });
    this.cy.on('mouseout', 'node', () => this.hover(undefined));
    this.cy.on('viewport drag', () => this.hover(undefined));
    this.cy.on('dbltap', (event) => {
      const target: unknown = event.target;
      if (target === this.cy) return;
      const ele = event.target as cytoscape.SingularElementReturnValue;
      if (ele.isNode() && ele.data('kind') === 'file') this.toggle(ele.id());
    });
    this.cy.on('dragfree viewport', () => this.saveSoon());
    // Dragging moves the grabbed nodes (and a module's chips): check only their lines.
    this.cy.on('drag', 'node', (event) => {
      const node = event.target as cytoscape.NodeSingular;
      this.dropStaleRoutes(node.union(node.descendants()).connectedEdges('.routed'));
    });

    this.stopObservingTheme = observeTheme(() => this.restyle());

    // Chip widths are measured in the bundled fonts: lay out again once they have loaded.
    // Faces load only when first used, and canvas measuring doesn't trigger that: ask for them.
    void Promise.all([
      document.fonts.load(`11px ${this.colors.fontMono}`),
      document.fonts.load(`600 12px ${this.colors.fontHead}`),
    ]).then(() => {
      if (this.cy.destroyed()) return;
      this.cy.style().update();
      if (this.laidOut && this.cy.nodes().nonempty()) this.runLayout({ fit: true, animate: false });
      else this.sizeChips();
    });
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
      this.laidOut = false;
      this.sizeChips();
      this.cy.viewport({ zoom: saved.zoom, pan: { x: saved.pan[0], y: saved.pan[1] } });
    } else {
      this.runLayout({ fit: true, animate: false });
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
    this.highlight.setTimes(this.ownMicros, this.viewOptions.heatBy === 'time');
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
    if (activity.errors && activity.errors.length > 0) {
      for (const { node, count } of activity.errors) {
        this.errors.set(node, (this.errors.get(node) ?? 0) + count);
      }
      for (const info of activity.exceptions ?? []) this.exceptions.set(info.node, info);
      this.reportErrors();
    } else if (activity.exceptions && activity.exceptions.length > 0) {
      // Debug mode: the type arrives after the stop was counted.
      for (const info of activity.exceptions) this.exceptions.set(info.node, info);
      this.highlight.redraw();
    }
    for (const t of activity.time ?? []) this.addTime(t);
    for (const { node, count } of activity.touched) {
      const before = this.heat.get(node);
      if (before === undefined) ranGrew = true;
      const value = (before ?? 0) + count;
      this.heat.set(node, value);
      if (value > this.heatMax) this.heatMax = value;
    }
    this.highlight.apply(activity);
    this.minimap?.redraw();
    const now = performance.now();
    this.stalls.update(activity.stacks, now, activity.touched.length > 0);
    if (this.stuckShown) this.checkStalls();
    if (threadsChanged) this.reportThreads();
    if (activity.touched.length > 0) this.events.onHeatMax(this.heatMax);
    if (ranGrew && this.viewOptions.ranOnly) this.refreshRanSoon();
  }

  /** Replaces the call and exception counts (run start, panel reload, replay seek). */
  resetHeat(
    counts: readonly NodeCount[],
    errors: readonly NodeCount[] = [],
    exceptions: readonly ExceptionInfo[] = [],
    time: readonly NodeTime[] = [],
  ): void {
    this.times.clear();
    this.ownMicros.clear();
    for (const t of time) this.addTime(t);
    this.errors.clear();
    for (const { node, count } of errors) this.errors.set(node, count);
    this.exceptions.clear();
    for (const info of exceptions) this.exceptions.set(info.node, info);
    this.reportErrors();
    this.heat.clear();
    this.heatMax = 0;
    for (const { node, count } of counts) {
      this.heat.set(node, count);
      if (count > this.heatMax) this.heatMax = count;
    }
    this.highlight.redraw();
    this.underlay.redraw();
    this.events.onHeatMax(this.heatMax);
    if (this.viewOptions.ranOnly) this.refreshRanSoon();
  }

  /**
   * Watches for code that looks stuck or looping while it runs freely (thresholds in seconds,
   * 0 turns a check off). Pass zeros while the run is paused (debugger, paused replay).
   */
  watchStalls(stuckSeconds: number, loopSeconds = 0): void {
    const stuckMs = Math.max(0, stuckSeconds) * 1000;
    const loopMs = Math.max(0, loopSeconds) * 1000;
    if (stuckMs === this.stuckMs && loopMs === this.loopMs) return;
    const wasOff = this.stuckMs === 0 && this.loopMs === 0;
    this.stuckMs = stuckMs;
    this.loopMs = loopMs;
    clearInterval(this.stallTimer);
    this.stallTimer = undefined;
    if (stuckMs > 0 || loopMs > 0) {
      // Coming back from a pause: the pause doesn't count.
      if (wasOff) this.stalls.restart(performance.now());
      this.stallTimer = setInterval(() => this.checkStalls(), 250);
    }
    this.checkStalls();
  }

  private checkStalls(): void {
    const found =
      this.stuckMs > 0 || this.loopMs > 0
        ? this.stalls.stalls(performance.now(), this.stuckMs, this.loopMs)
        : [];
    if (found.length === 0 && !this.stuckShown) return;
    this.stuckShown = found.length > 0;
    this.highlight.setStuck(found);
    this.events.onStuck(
      found.map((s) => {
        const node = this.index.get(s.node);
        return { ...s, name: node?.name ?? s.node, file: node?.file ?? '' };
      }),
    );
  }

  /** A new run: threads get their colours afresh. */
  startRun(): void {
    this.stalls.clear();
    this.threads.clear();
    this.highlight.threadColours.clear();
    this.reportThreads();
  }

  clearActivity(): void {
    this.stalls.clear();
    this.checkStalls();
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
    this.runLayout({ fit: true, animate: !this.large });
  }

  /** Centres a node, expanding its file first if needed. */
  /**
   * Centres a node (expanding its file first) and selects it; `flash` also rings it, for the
   * search box. False when the node is unknown or hidden by the filters.
   */
  reveal(id: NodeId, flash = false): boolean {
    const node = this.index.get(id);
    if (!node) return false;
    if (node.parent !== undefined && !this.expanded.has(node.parent)) {
      this.expanded.add(node.parent);
      this.refresh(true, node.parent);
    }
    const ele = this.cy.getElementById(this.index.representative(id, this.expanded) ?? id);
    if (ele.empty()) return false;
    this.cy.elements(':selected').unselect();
    ele.select();
    this.cy.stop();
    this.cy.animate(
      { center: { eles: ele }, zoom: Math.max(this.cy.zoom(), 1) },
      {
        duration: 300,
        complete: () => {
          if (!flash || ele.removed()) return;
          const p = ele.renderedPosition();
          this.highlight.ripple(p.x, p.y);
          setTimeout(() => {
            if (!ele.removed())
              this.highlight.ripple(ele.renderedPosition().x, ele.renderedPosition().y);
          }, 220);
        },
      },
    );
    return true;
  }

  /** The functions that took the most own time in this run, slowest first. */
  slowest(limit = 8): TimedNode[] {
    const list: TimedNode[] = [];
    for (const [id, t] of this.times) {
      const node = this.index.get(id);
      if (!node || node.kind !== 'function' || t.own <= 0) continue;
      list.push({
        id,
        name: node.name,
        file: node.file,
        calls: this.heat.get(id) ?? 0,
        total: t.total,
        own: t.own,
      });
    }
    return list.sort((a, b) => b.own - a.own).slice(0, limit);
  }

  private addTime({ node, total, own }: NodeTime): void {
    const t = this.times.get(node) ?? { total: 0, own: 0 };
    t.total += total;
    t.own += own;
    this.times.set(node, t);
    this.ownMicros.set(node, Math.round(t.own * 1e6));
  }

  /** Marks each changed function of a comparison on the map (no changes clears them). */
  setCompare(changes: readonly CompareChange[], byTime: boolean): void {
    const marks = new Map<NodeId, ChangeMark>();
    for (const change of changes) marks.set(change.node, changeMark(change, byTime));
    this.highlight.setMarks(marks);
  }

  /** The name and file of a node, for lists. */
  describe(id: NodeId): { name: string; file: string } | undefined {
    const node = this.index.get(id);
    return node ? { name: node.name, file: node.file } : undefined;
  }

  /** Functions and files matching `query`, best first (see shared/search.ts). */
  search(query: string, limit = 12): SearchHit[] {
    return searchNodes(this.index.all(), query, limit);
  }

  /** Draws an overview of the map on `canvas`; returns a function that detaches it. */
  attachMinimap(canvas: HTMLCanvasElement): () => void {
    this.minimap?.dispose();
    const minimap = new Minimap(
      this.cy,
      canvas,
      () => this.colors,
      () => {
        const roots = new Set<NodeId>();
        for (const id of this.highlight.running()) {
          const ele = this.cy.getElementById(id);
          if (ele.nonempty()) roots.add(ele.isChild() ? ele.parent().first().id() : id);
        }
        return roots;
      },
    );
    this.minimap = minimap;
    return () => {
      minimap.dispose();
      if (this.minimap === minimap) this.minimap = undefined;
    };
  }

  /** Activity frames drawn since the last call (for the fps readout). */
  takeRenderCount(): number {
    return this.highlight.takeDrawCount();
  }

  dispose(): void {
    clearTimeout(this.saveTimer);
    clearTimeout(this.ranRefreshTimer);
    clearInterval(this.stallTimer);
    this.layout?.stop();
    this.highlight.dispose();
    this.underlay.dispose();
    this.minimap?.dispose();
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
        else this.cy.add(edgeData(e, this.isIntra(e)));
      }
    });
    this.setLarge(visible.nodes.length > LARGE_GRAPH);
    this.reportStats(visible);
    if (relayout || added > 0) {
      this.runLayout({ fit: anchor === undefined && relayout, animate: !this.large, anchor });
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
      ...visible.edges.map((e) => edgeData(e, this.isIntra(e))),
    ];
  }

  /** A call between two functions of one expanded file. */
  private isIntra(e: VisibleEdge): boolean {
    if (e.source === e.target) return false;
    const a = this.index.get(e.source);
    const b = this.index.get(e.target);
    return a?.parent !== undefined && a.parent === b?.parent && this.expanded.has(a.parent);
  }

  /**
   * Places modules and chips (module-layout.ts). It is deterministic and fast, so it runs on
   * every structural change; `anchor` keeps that node where it was (the file just toggled).
   */
  private runLayout(options: {
    fit: boolean;
    animate: boolean;
    anchor?: NodeId | undefined;
  }): void {
    this.layout?.stop();
    if (this.cy.nodes().empty()) return;
    const visible = this.index.visible(this.expanded, this.filter());
    const board = layoutBoard(visible, (text, kind) => measureText(text, kind, this.colors));
    const placed = board.placed;
    this.setRoutes(placed, board.routes);
    let dx = 0;
    let dy = 0;
    const anchor =
      options.anchor === undefined ? undefined : this.cy.getElementById(options.anchor);
    const target = options.anchor === undefined ? undefined : placed.get(options.anchor);
    if (anchor?.nonempty() && target) {
      // Keep the anchor's top-left corner in place (its size changes when it expands).
      const bb = anchor.boundingBox({ includeLabels: true });
      dx = bb.x1 - (target.x - target.w / 2);
      dy = bb.y1 - (target.y - target.h / 2);
    }
    this.sizeChips(placed);
    const positions: Record<NodeId, { x: number; y: number }> = {};
    for (const [id, p] of placed) positions[id] = { x: p.x + dx, y: p.y + dy };
    const leaves = this.cy.nodes().filter((n) => n.isChildless());
    const layout = leaves.layout({
      name: 'preset',
      positions: (n: cytoscape.NodeSingular) => positions[n.id()] ?? n.position(),
      animate: options.animate,
      animationDuration: 260,
      animationEasing: 'ease-out-cubic',
      fit: options.fit,
      padding: 28,
    } as cytoscape.LayoutOptions);
    this.events.onBusy(true);
    layout.one('layoutstop', () => {
      if (this.layout === layout) {
        this.layout = undefined;
        this.events.onBusy(false);
        this.setLoopDistances();
        this.saveSoon();
      }
    });
    this.layout = layout;
    this.laidOut = true;
    layout.run();
  }

  /** Chip widths (one per module) and label offsets, so labels sit left on the chip. */
  private sizeChips(placed?: Map<NodeId, Placed>): void {
    const widths = new Map<NodeId, number>();
    if (placed) {
      for (const [id, p] of placed) widths.set(id, p.w);
    } else {
      // Restored positions: size chips the way the layout would, without moving anything.
      const visible = this.index.visible(this.expanded, this.filter());
      const board = layoutBoard(visible, (s, k) => measureText(s, k, this.colors));
      for (const [id, p] of board.placed) widths.set(id, p.w);
      this.setRoutes(board.placed, board.routes);
      // The saved positions may not be the layout's (modules the user moved).
      this.dropStaleRoutes(this.cy.edges('.routed'));
    }
    this.cy.batch(() => {
      this.cy.nodes().forEach((n) => {
        if (n.isParent()) return;
        const w = widths.get(n.id()) ?? METRICS.minChip;
        const label = String(n.data('label') ?? '');
        const kind = n.data('kind') === 'file' ? 'head' : 'chip';
        const textWidth = measureText(label, kind, this.colors);
        // Function labels start 9 px from the chip's left edge; file tiles stay centred.
        const tx = kind === 'chip' ? -w / 2 + 9 + textWidth / 2 : 0;
        n.data({ w, tx });
      });
    });
    this.setLoopDistances();
  }

  /**
   * Calls between modules follow the layout's routes (module-layout.ts). Cytoscape takes segment
   * points relative to the line between the two nodes' centres, so they move with the nodes:
   * a point P is S + w·(T − S) + d·n, where n is that line's unit normal (−dy, dx).
   */
  private setRoutes(placed: Map<NodeId, Placed>, routes: Map<string, Point[]>): void {
    this.cy.batch(() => {
      this.cy.edges().forEach((e) => {
        const points = routes.get(e.id());
        const s = placed.get(e.source().id());
        const t = placed.get(e.target().id());
        const dx = (t?.x ?? 0) - (s?.x ?? 0);
        const dy = (t?.y ?? 0) - (s?.y ?? 0);
        const length2 = dx * dx + dy * dy;
        if (!points || points.length === 0 || !s || length2 < 1) {
          if (e.hasClass('routed')) e.removeClass('routed');
          return;
        }
        const length = Math.sqrt(length2);
        const sw: number[] = [];
        const sd: number[] = [];
        for (const p of points) {
          const px = p.x - s.x;
          const py = p.y - s.y;
          sw.push((px * dx + py * dy) / length2);
          sd.push((py * dx - px * dy) / length);
        }
        // The offset between the ends this route was planned for: see dropStaleRoutes().
        e.data({ sw, sd, rdx: dx, rdy: dy });
        if (!e.hasClass('routed')) e.addClass('routed');
      });
    });
  }

  /**
   * A route only fits the layout it was planned in. When its ends are no longer where they were
   * relative to each other (a module was dragged, or positions came from saved state), its bends
   * would stretch across other modules, so the line goes back to the plain style.
   */
  private dropStaleRoutes(edges: cytoscape.EdgeCollection): void {
    const stale = edges.filter((e) => {
      if (!e.hasClass('routed')) return false;
      const s = e.source().position();
      const t = e.target().position();
      const rdx = Number(e.data('rdx'));
      const rdy = Number(e.data('rdy'));
      return Math.abs(t.x - s.x - rdx) > 1 || Math.abs(t.y - s.y - rdy) > 1;
    });
    if (stale.nonempty()) stale.removeClass('routed');
  }

  /** Calls inside a module bulge out to the right, more for chips further apart. */
  private setLoopDistances(): void {
    this.cy.batch(() => {
      this.cy.edges('.intra').forEach((e) => {
        const s = e.source().position();
        const t = e.target().position();
        const rows = Math.abs(t.y - s.y) / METRICS.row;
        // Perpendicular to source → target: going down, positive is to the right.
        const side = t.y >= s.y ? 1 : -1;
        e.data('cpd', side * (16 + Math.min(rows, 8) * 5));
      });
    });
  }

  private hover(ele: cytoscape.NodeSingular | undefined): void {
    if (!ele || ele.removed()) {
      this.highlight.setHovered(undefined);
      this.events.onHover(undefined);
      return;
    }
    const id = ele.id();
    const node = this.index.get(id);
    this.highlight.setHovered(id);
    if (!node) return;
    let calls = this.heat.get(id) ?? 0;
    let errors = this.errors.get(id) ?? 0;
    if (node.kind === 'file') {
      calls = 0;
      errors = 0;
      for (const [n, v] of this.heat) if (this.index.get(n)?.parent === id) calls += v;
      for (const [n, v] of this.errors) if (this.index.get(n)?.parent === id) errors += v;
    }
    const bb = ele.renderedBoundingBox({ includeLabels: ele.isParent() });
    const exception = node.kind === 'function' ? this.exceptions.get(id) : undefined;
    const time = node.kind === 'function' ? this.times.get(id) : undefined;
    this.events.onHover({
      id,
      name: node.name,
      file: node.file,
      kind: node.kind,
      calls,
      errors,
      ...(exception ? { exception: { type: exception.type, message: exception.message } } : {}),
      ...(time ? { time: { total: time.total, own: time.own } } : {}),
      box: { x1: bb.x1, y1: bb.y1, x2: bb.x2, y2: bb.y2 },
    });
  }

  private reportErrors(): void {
    let total = 0;
    for (const v of this.errors.values()) total += v;
    this.events.onErrors(total);
    this.highlight.redraw();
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
    this.underlay.redraw();
    this.highlight.redraw();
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
