import cytoscape from 'cytoscape';
import { changeMark, type ChangeMark } from '../../shared/activity-view';
import { GraphIndex, type NodeFilter, type VisibleGraph } from '../../shared/graph-view';
import { layoutFiles } from '../../shared/metro/files-layout';
import { layoutFunctions } from '../../shared/metro/functions-layout';
import type { Scene } from '../../shared/metro/scene';
import type { MapEdge, MapNode, NodeId } from '../../shared/model';
import type {
  ActivityMessage,
  CompareChange,
  ExceptionInfo,
  GraphPatchMessage,
  NodeCount,
  NodeTime,
} from '../../shared/protocol';
import { searchNodes, type SearchHit } from '../../shared/search';
import { StallDetector, type Stall } from '../../shared/stall-detector';
import { getState, setState } from '../vscode-api';
import { buildStyle, measureText } from './style';
import { observeTheme, readThemeColors, type ThemeColors } from './theme';
import { TrackLayer } from './track';
import { TrainLayer, type Step } from './train';

/** Above this many functions the map shows files, whatever the settings say. */
const MOST_FUNCTIONS = 600;
/** The map never opens larger than this. */
const MOST_ZOOM = 1.25;

export interface MapStats {
  files: number;
  functions: number;
  /** Stations on the map after filters. */
  shown: number;
  /** The file whose functions are shown, when one was opened from the files map. */
  open: NodeId | undefined;
  level: Scene['kind'];
}

/** View options chosen in the menu; saved with the webview state. */
export interface ViewOptions {
  ranOnly: boolean;
  /** Folder filter; undefined = all folders. */
  folder: string | undefined;
}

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
  /** Folders available to the folder filter. */
  onFolders(folders: string[]): void;
  /** Where the train is going (undefined: nowhere). */
  onStep(step: StepInfo | undefined): void;
  /** What the pointer is on, or what was clicked. */
  onFocus(info: FocusInfo | undefined): void;
  /** The exception this run is about, if any. */
  onFailure(failure: FailureInfo | undefined): void;
  /** Threads that look stuck right now (empty when none). */
  onStuck(stalls: StuckInfo[]): void;
}

export interface StuckInfo extends Stall {
  name: string;
  /** Workspace-relative file of the node. */
  file: string;
}

export interface StepInfo {
  id: NodeId;
  name: string;
  file: string;
  line?: number;
  calls: number;
}

export interface FailureInfo {
  id: NodeId;
  name: string;
  file: string;
  line?: number;
  type: string;
  message: string;
}

export interface FocusInfo {
  id: NodeId;
  kind: 'file' | 'function';
  name: string;
  file: string;
  calls: number;
  errors: number;
  functions: number;
  /** Clicked, not just pointed at: it stays and offers what can be done with it. */
  picked: boolean;
  own?: number;
  exception?: { type: string; message: string };
}

/** Saved with the webview's state so a reload or a hidden/shown panel looks the same. */
interface SavedState {
  v: 2;
  signature: string;
  open?: NodeId;
  zoom: number;
  pan: [number, number];
  /** The whole map was in view: fit it again, whatever the window's size. */
  follows?: boolean;
  view?: Partial<ViewOptions>;
}

function savedView(raw: unknown): ViewOptions {
  const view =
    typeof raw === 'object' && raw !== null ? (raw as { view?: unknown }).view : undefined;
  const v = (typeof view === 'object' && view !== null ? view : {}) as Partial<
    Record<keyof ViewOptions, unknown>
  >;
  return {
    ranOnly: v.ranOnly === true,
    folder: typeof v.folder === 'string' ? v.folder : undefined,
  };
}

function isSavedState(value: unknown): value is SavedState {
  if (typeof value !== 'object' || value === null) return false;
  const s = value as Partial<SavedState>;
  return (
    s.v === 2 &&
    typeof s.signature === 'string' &&
    typeof s.zoom === 'number' &&
    Array.isArray(s.pan) &&
    s.pan.length === 2
  );
}

/** Cheap identity for a graph, so state saved for another graph is not applied to this one. */
function signatureOf(nodes: readonly MapNode[]): string {
  return `${nodes.length}|${nodes[0]?.id ?? ''}|${nodes[nodes.length - 1]?.id ?? ''}`;
}

/**
 * Owns Cytoscape and the map: lays out the files or one file's functions, applies activity and
 * saves view state. The graph itself never lives in Svelte state.
 */
export class MapController {
  private readonly cy: cytoscape.Core;
  private readonly track: TrackLayer;
  private readonly train: TrainLayer;
  private readonly stopObservingTheme: () => void;
  private index = new GraphIndex({ nodes: [], edges: [] });
  private signature = '';
  /** Small project: all functions on one map. Otherwise files, opened one at a time. */
  private flat = true;
  private open: NodeId | undefined;
  private scene: Scene | undefined;
  /** Calls found while running; drawn after the run, so the map doesn't move under the train. */
  private stale = false;
  private running = false;
  private readonly errors = new Map<NodeId, number>();
  private readonly exceptions = new Map<NodeId, ExceptionInfo>();
  private failure: FailureInfo | undefined;
  private readonly times = new Map<NodeId, { total: number; own: number }>();
  private readonly stalls = new StallDetector();
  private stallTimer: ReturnType<typeof setInterval> | undefined;
  private stuckMs = 0;
  private loopMs = 0;
  private stuckShown = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private ranRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  private colors: ThemeColors;
  private viewOptions: ViewOptions = savedView(getState());
  /** Calls per node in this run (0 = was on a stack); its keys are what ran. */
  private readonly calls = new Map<NodeId, number>();
  /** The stations of what ran. */
  private readonly ran = new Set<NodeId>();
  private readonly failed = new Map<NodeId, string>();
  private folders: string[] = [];
  private picked: NodeId | undefined;
  private hovered: NodeId | undefined;
  private changes: { list: readonly CompareChange[]; byTime: boolean } = {
    list: [],
    byTime: false,
  };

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
      autoungrabify: true,
      autounselectify: true,
    });
    this.train = new TrainLayer(
      this.cy,
      container,
      {
        colors: () => this.colors,
        station: (id) => this.station(id),
        nameOf: (id) => this.index.get(id)?.name ?? id,
        ran: () => this.ran,
        failure: (id) => this.failed.get(id),
      },
      (step) => this.events.onStep(this.stepInfo(step)),
    );
    this.track = new TrackLayer(
      this.cy,
      container,
      () => this.colors,
      (id) => this.train.names(id),
    );

    this.cy.on('tap', (event) => {
      const target: unknown = event.target;
      if (target === this.cy) {
        this.pick(undefined);
        return;
      }
      const id = this.nodeOf(event.target as cytoscape.NodeSingular);
      const kind = this.index.get(id)?.kind;
      if (kind === 'function') this.events.onOpen(id);
      else if (this.scene?.kind === 'files') this.pick(id);
      else this.events.onOpen(id);
    });
    this.cy.on('dbltap', 'node', (event) => {
      if (this.scene?.kind !== 'files') return;
      this.openFile(this.nodeOf(event.target as cytoscape.NodeSingular));
    });
    this.cy.on('mouseover', 'node', (event) => {
      container.style.cursor = 'pointer';
      this.hover(this.nodeOf(event.target as cytoscape.NodeSingular));
    });
    this.cy.on('mouseout', 'node', () => {
      container.style.cursor = '';
      this.hover(undefined);
    });
    this.cy.on('viewport', () => this.saveSoon());
    // The whole map stays in view while the panel changes size, until the user moves it.
    this.cy.on('dragpan scrollzoom pinchzoom', () => (this.follows = false));
    this.cy.on('resize', () => {
      if (this.follows && this.scene) this.cy.viewport(this.fitted());
    });

    this.stopObservingTheme = observeTheme(() => this.restyle());

    // Names are measured in the bundled font, which loads only when first asked for.
    void Promise.all([
      document.fonts.load("400 15px 'Archivo'"),
      document.fonts.load("700 15px 'Archivo'"),
    ]).then(() => {
      if (!this.cy.destroyed() && this.scene) this.rebuild({ fit: this.follows });
    });
  }

  /** The map was fitted to the window, and not moved since. */
  private follows = true;

  /** Replaces the whole graph. Saved state is used when it belongs to this graph. */
  reset(nodes: MapNode[], edges: MapEdge[], defaultExpanded: NodeId[]): void {
    this.index = new GraphIndex({ nodes, edges });
    this.signature = signatureOf(nodes);
    const functions = nodes.filter((n) => n.kind === 'function').length;
    this.flat = defaultExpanded.length > 0 && functions <= MOST_FUNCTIONS;
    const raw = getState();
    const saved = isSavedState(raw) && raw.signature === this.signature ? raw : undefined;
    this.open =
      !this.flat && saved?.open !== undefined && this.index.get(saved.open)?.kind === 'file'
        ? saved.open
        : undefined;
    this.pick(undefined);
    this.reportFolders();
    this.rebuild({ fit: !saved });
    if (saved) {
      this.follows = saved.follows === true;
      if (this.follows) this.cy.viewport(this.fitted());
      else this.cy.viewport({ zoom: saved.zoom, pan: { x: saved.pan[0], y: saved.pan[1] } });
    }
  }

  patch(message: GraphPatchMessage): void {
    for (const id of message.removeEdges ?? []) this.index.removeEdge(id);
    for (const id of message.removeNodes ?? []) this.index.removeNode(id);
    for (const node of message.addNodes ?? []) this.index.addNode(node);
    for (const edge of message.addEdges ?? []) this.index.addEdge(edge);
    this.reportFolders();
    const nodes = (message.addNodes?.length ?? 0) + (message.removeNodes?.length ?? 0);
    if (this.running && nodes === 0) this.stale = true;
    else this.rebuild({ fit: false });
  }

  get view(): ViewOptions {
    return { ...this.viewOptions };
  }

  /** Changes view options; filters lay the map out again. */
  setView(change: Partial<ViewOptions>): void {
    this.viewOptions = { ...this.viewOptions, ...change };
    this.rebuild({ fit: true });
    this.saveSoon();
  }

  applyActivity(activity: ActivityMessage): void {
    this.running = true;
    const before = this.ran.size;
    for (const stack of activity.stacks) {
      for (const node of stack.frames) this.countCalls(node, 0);
    }
    for (const { node, count } of activity.touched) this.countCalls(node, count);
    for (const { node, count } of activity.errors ?? []) {
      this.errors.set(node, (this.errors.get(node) ?? 0) + count);
    }
    for (const info of activity.exceptions ?? []) {
      const stack = activity.stacks.find((s) => s.frames[0] === info.node);
      this.addException(info, stack?.line);
    }
    if ((activity.errors?.length ?? 0) + (activity.exceptions?.length ?? 0) > 0) this.markFailed();
    for (const t of activity.time ?? []) this.addTime(t);
    this.train.apply(activity);
    const now = performance.now();
    this.stalls.update(activity.stacks, now, activity.touched.length > 0);
    if (this.stuckShown) this.checkStalls();
    if (this.ran.size > before) {
      this.track.redraw();
      if (this.viewOptions.ranOnly) this.refreshRanSoon();
    }
  }

  /** Replaces the call and exception counts (run start, panel reload, replay seek). */
  resetHeat(
    counts: readonly NodeCount[],
    errors: readonly NodeCount[] = [],
    exceptions: readonly ExceptionInfo[] = [],
    time: readonly NodeTime[] = [],
  ): void {
    this.times.clear();
    for (const t of time) this.addTime(t);
    this.errors.clear();
    for (const { node, count } of errors) this.errors.set(node, count);
    this.exceptions.clear();
    this.failure = undefined;
    this.events.onFailure(undefined);
    for (const info of exceptions) this.addException(info, undefined);
    this.calls.clear();
    this.ran.clear();
    for (const { node, count } of counts) this.countCalls(node, count);
    this.markFailed();
    this.train.skip();
    this.train.redraw();
    this.track.redraw();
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
    const stations = new Set<NodeId>();
    for (const s of found) {
      const id = this.station(s.node);
      if (id !== undefined) stations.add(id);
    }
    this.train.setStuck(stations);
    this.events.onStuck(
      found.map((s) => {
        const node = this.index.get(s.node);
        return { ...s, name: node?.name ?? s.node, file: node?.file ?? '' };
      }),
    );
  }

  startRun(): void {
    this.stalls.clear();
    this.running = true;
    this.pick(undefined);
  }

  /** The run ended. What ran stays marked. */
  finishRun(): void {
    this.running = false;
    this.stalls.clear();
    this.checkStalls();
    this.train.finish();
  }

  /** Shows one file's functions; undefined goes back to all files. */
  openFile(file: NodeId | undefined): void {
    if (this.flat || file === this.open) return;
    const before = this.open;
    this.open = file;
    this.pick(undefined);
    this.rebuild({ fit: true });
    if (before !== undefined) this.events.onToggle(before, false);
    if (file !== undefined) this.events.onToggle(file, true);
    this.saveSoon();
  }

  fit(): void {
    this.follows = true;
    this.cy.stop();
    this.cy.animate({ ...this.fitted() }, { duration: 250 });
  }

  /**
   * Shows a node and points at it. `jump` (search, lists) opens its file's functions when needed
   * and always centres; without it the map only moves when the node is out of sight. False when
   * the node is unknown or hidden by the filters.
   */
  reveal(id: NodeId, jump = false): boolean {
    const node = this.index.get(id);
    if (!node) return false;
    if (!this.flat) {
      if (jump && node.kind === 'function' && !this.scene?.stations.has(id)) {
        this.openFile(node.parent ?? node.file);
      } else if (this.station(id) === undefined) {
        this.openFile(undefined);
      }
    }
    const station = this.station(id) ?? this.firstIn(id);
    const point = station === undefined ? undefined : this.scene?.stations.get(station)?.point;
    if (station === undefined || !point) return false;
    const pan = this.cy.pan();
    const now = this.cy.zoom();
    const x = point.x * now + pan.x;
    const y = point.y * now + pan.y;
    const inside = x > 60 && y > 60 && x < this.cy.width() - 60 && y < this.cy.height() - 60;
    if (jump || !inside) {
      this.follows = false;
      const zoom = jump ? Math.max(now, 1) : now;
      this.cy.stop();
      this.cy.animate(
        {
          zoom,
          pan: {
            x: this.cy.width() / 2 - point.x * zoom,
            y: this.cy.height() / 2 - point.y * zoom,
          },
        },
        { duration: 300 },
      );
    }
    if (jump) this.pick(station);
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
        calls: this.calls.get(id) ?? 0,
        total: t.total,
        own: t.own,
      });
    }
    return list.sort((a, b) => b.own - a.own).slice(0, limit);
  }

  /** Marks each changed function of a comparison on the map (no changes clears them). */
  setCompare(changes: readonly CompareChange[], byTime: boolean): void {
    this.changes = { list: changes, byTime };
    const marks = new Map<NodeId, ChangeMark>();
    for (const change of changes) {
      const id = this.station(change.node);
      if (id !== undefined && !marks.has(id)) marks.set(id, changeMark(change, byTime));
    }
    this.train.setMarks(marks);
    this.track.redraw();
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

  /** Activity frames drawn since the last call. */
  takeRenderCount(): number {
    return this.train.takeDrawCount();
  }

  dispose(): void {
    clearTimeout(this.saveTimer);
    clearTimeout(this.ranRefreshTimer);
    clearInterval(this.stallTimer);
    this.train.dispose();
    this.track.dispose();
    this.stopObservingTheme();
    this.cy.destroy();
  }

  // ---- internals ----

  /** The station a node is shown at: its own, or its file's. */
  private station(id: NodeId): NodeId | undefined {
    const stations = this.scene?.stations;
    if (!stations) return undefined;
    if (stations.has(id)) return id;
    const parent = this.index.get(id)?.parent;
    return parent !== undefined && stations.has(parent) ? parent : undefined;
  }

  /** A file's first function, where files have no station of their own. */
  private firstIn(file: NodeId): NodeId | undefined {
    return this.index.childrenOf(file).find((f) => this.scene?.stations.has(f.id))?.id;
  }

  private nodeOf(ele: cytoscape.NodeSingular): NodeId {
    return String(ele.data('node'));
  }

  /** What the map shows now: all functions, one file's, or the files. */
  private visible(): VisibleGraph {
    if (this.open !== undefined) {
      const all = this.index.visible(new Set(this.index.files().map((f) => f.id)));
      const own = new Set(this.index.childrenOf(this.open).map((f) => f.id));
      const edges = all.edges.filter((e) => own.has(e.source) || own.has(e.target));
      const near = new Set([...own, ...edges.flatMap((e) => [e.source, e.target])]);
      return { nodes: all.nodes.filter((n) => near.has(n.id)), edges };
    }
    const expanded = this.flat ? this.index.files().map((f) => f.id) : [];
    return this.index.visible(new Set(expanded), this.filter());
  }

  /** Lays the map out again and hands it to Cytoscape and the canvases. */
  private rebuild(options: { fit: boolean }): void {
    this.stale = false;
    this.hover(undefined);
    const visible = this.visible();
    const files = this.index.files().map((f) => f.id);
    const colours = new Map(files.map((id, i) => [id, i]));
    const scene =
      this.flat || this.open !== undefined
        ? layoutFunctions(visible, measureText, (file) => colours.get(file) ?? 0)
        : layoutFiles(visible, measureText);
    this.scene = scene;
    this.cy.batch(() => {
      this.cy.elements().remove();
      const size = scene.kind === 'files' ? 22 : 32;
      this.cy.add([
        ...[...scene.stations.values()].map((s): cytoscape.ElementDefinition => ({
          group: 'nodes',
          data: { id: s.id, node: s.id, w: size, h: size },
          position: { ...s.point },
        })),
        ...(scene.kind === 'files' ? [] : scene.plates).map(
          (p, i): cytoscape.ElementDefinition => ({
            group: 'nodes',
            data: { id: `plate:${i}`, node: p.id, w: p.width, h: 26 },
            position: { ...p.point },
          }),
        ),
      ]);
    });
    this.ran.clear();
    for (const id of this.calls.keys()) this.addRan(id);
    this.markFailed();
    this.train.setScene(scene);
    this.track.setScene(scene);
    this.setCompare(this.changes.list, this.changes.byTime);
    if (options.fit) this.follows = true;
    if (this.follows) this.cy.viewport(this.fitted());
    this.events.onStats({
      files: files.length,
      functions: files.reduce((n, id) => n + this.index.childrenOf(id).length, 0),
      shown: scene.stations.size,
      open: this.open,
      level: scene.kind,
    });
  }

  /** The viewport that shows the whole map, with the first line running in from the left edge. */
  private fitted(): { zoom: number; pan: { x: number; y: number } } {
    const b = this.scene?.bounds ?? { x1: 0, y1: 0, x2: 1, y2: 1 };
    const width = this.cy.width();
    const height = this.cy.height();
    const room = { x: 24, y: 28 };
    const zoom = Math.max(
      0.05,
      Math.min(
        MOST_ZOOM,
        (width - room.x * 2) / (b.x2 - b.x1),
        (height - room.y * 2) / (b.y2 - b.y1),
      ),
    );
    return {
      zoom,
      pan: {
        x: (width - (b.x2 - b.x1) * zoom) / 2 - b.x1 * zoom,
        y: (height - (b.y2 - b.y1) * zoom) / 2 - b.y1 * zoom,
      },
    };
  }

  private filter(): NodeFilter {
    const { folder, ranOnly } = this.viewOptions;
    const filter: NodeFilter = {};
    if (folder !== undefined && this.folders.includes(folder)) filter.folder = folder;
    if (ranOnly) filter.only = new Set(this.calls.keys());
    return filter;
  }

  /** "Only what ran" shows new nodes as they run, at most about once a second. */
  private refreshRanSoon(): void {
    if (this.ranRefreshTimer !== undefined) return;
    this.ranRefreshTimer = setTimeout(() => {
      this.ranRefreshTimer = undefined;
      this.rebuild({ fit: true });
    }, 800);
  }

  private reportFolders(): void {
    const folders = this.index.folders();
    if (folders.join('\n') === this.folders.join('\n')) return;
    this.folders = folders;
    this.events.onFolders(folders);
  }

  private countCalls(node: NodeId, count: number): void {
    const before = this.calls.get(node);
    if (before === undefined) this.addRan(node);
    if (before === undefined || count > 0) this.calls.set(node, (before ?? 0) + count);
  }

  private addRan(node: NodeId): void {
    const id = this.station(node);
    if (id !== undefined) this.ran.add(id);
  }

  private addTime({ node, total, own }: NodeTime): void {
    const t = this.times.get(node) ?? { total: 0, own: 0 };
    t.total += total;
    t.own += own;
    this.times.set(node, t);
  }

  /**
   * An exception leaves each function on its way out, innermost first: the sentence names the
   * first one, where it was raised.
   */
  private addException(info: ExceptionInfo, line: number | undefined): void {
    this.exceptions.set(info.node, info);
    const same = this.failure?.type === info.type && this.failure.message === info.message;
    if (same && (line === undefined || this.failure?.id !== info.node)) return;
    const node = this.index.get(info.node);
    this.failure = {
      id: info.node,
      name: node?.name ?? info.node,
      file: node?.file ?? '',
      type: info.type,
      message: info.message,
      ...(line === undefined ? {} : { line }),
    };
    this.events.onFailure(this.failure);
  }

  /** The exception to show at each station. */
  private markFailed(): void {
    this.failed.clear();
    for (const [node, count] of this.errors) {
      const id = this.station(node);
      if (count > 0 && id !== undefined) {
        this.failed.set(id, this.exceptions.get(node)?.type ?? 'exception');
      }
    }
    this.train.redraw();
  }

  private stepInfo(step: Step | undefined): StepInfo | undefined {
    // The train has left: now the calls found during the run can be drawn.
    if (!step) {
      if (!this.running && this.stale) this.rebuildLater();
      return undefined;
    }
    const node = this.index.get(step.node);
    return {
      id: step.node,
      name: node?.name ?? step.node,
      file: node?.file ?? '',
      calls: this.calls.get(step.node) ?? 0,
      ...(step.line === undefined ? {} : { line: step.line }),
    };
  }

  private rebuildLater(): void {
    setTimeout(() => {
      if (this.stale && !this.running && !this.cy.destroyed()) this.rebuild({ fit: false });
    }, 1200);
  }

  private pick(id: NodeId | undefined): void {
    this.picked = id;
    this.reportFocus();
  }

  private hover(id: NodeId | undefined): void {
    this.hovered = id;
    this.reportFocus();
  }

  private reportFocus(): void {
    const id = this.hovered ?? this.picked;
    this.train.point(id);
    const node = id === undefined ? undefined : this.index.get(id);
    if (id === undefined || !node) {
      this.events.onFocus(undefined);
      return;
    }
    const inside = node.kind === 'file' ? this.index.childrenOf(id).map((f) => f.id) : [id];
    const sum = (map: ReadonlyMap<NodeId, number>): number =>
      inside.reduce((n, f) => n + (map.get(f) ?? 0), 0);
    const own = inside.reduce((n, f) => n + (this.times.get(f)?.own ?? 0), 0);
    const exception = inside.map((f) => this.exceptions.get(f)).find((e) => e !== undefined);
    this.events.onFocus({
      id,
      kind: node.kind,
      name: node.name,
      file: node.file,
      calls: sum(this.calls),
      errors: sum(this.errors),
      functions: node.kind === 'file' ? inside.length : 0,
      picked: id === this.picked,
      ...(own > 0 ? { own } : {}),
      ...(exception ? { exception: { type: exception.type, message: exception.message } } : {}),
    });
  }

  private saveSoon(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 400);
  }

  private save(): void {
    const pan = this.cy.pan();
    const state: SavedState = {
      v: 2,
      signature: this.signature,
      ...(this.open === undefined ? {} : { open: this.open }),
      zoom: this.cy.zoom(),
      pan: [pan.x, pan.y],
      follows: this.follows,
      view: this.viewOptions,
    };
    setState(state);
  }

  private restyle(): void {
    this.colors = readThemeColors();
    this.cy.style(buildStyle(this.colors));
    this.track.redraw();
    this.train.redraw();
  }
}
