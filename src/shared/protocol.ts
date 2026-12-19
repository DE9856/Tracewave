// Messages between the extension and the webview. Imported by both bundles: no vscode, no DOM.
// Change both sides together; bump PROTOCOL_VERSION on breaking changes. Full table: PLAN.md §4.

import type { MapEdge, MapNode, NodeId } from './model';

export const PROTOCOL_VERSION = 1;

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type RunMode = 'idle' | 'debug' | 'live' | 'replay' | 'demo';
export type MapState = 'idle' | 'mapping' | 'no-folder';

// ---- extension → webview ----

export interface InitMessage {
  type: 'init';
  protocol: number;
  settings: Record<string, unknown>;
}

export interface GraphResetMessage {
  type: 'graph/reset';
  nodes: MapNode[];
  edges: MapEdge[];
  /** File ids shown expanded when the webview has no saved state of its own. */
  expanded: NodeId[];
}

export interface GraphPatchMessage {
  type: 'graph/patch';
  addNodes?: MapNode[];
  removeNodes?: NodeId[];
  addEdges?: MapEdge[];
  removeEdges?: string[];
}

export interface RunStateMessage {
  type: 'run/state';
  mode: RunMode;
  label?: string;
}

export interface ThreadStack {
  thread: number;
  /** Thread name, when the runtime reports one (shown in the legend). */
  name?: string;
  /** Top first. */
  frames: NodeId[];
  /**
   * Functions this thread entered since the previous message, when the source counts calls per
   * thread (live mode). Omitted when unknown; empty when the thread called nothing.
   */
  entered?: NodeCount[];
  /** The 0-based line running in the top frame (`frames[0]`), when the source knows it. */
  line?: number;
}

export interface NodeCount {
  node: NodeId;
  count: number;
}

/** The last exception that left a node: its type name and the first line of its message. */
export interface ExceptionInfo {
  node: NodeId;
  type: string;
  message: string;
}

/** Seconds spent in a node: `total` includes its callees, `own` doesn't. */
export interface NodeTime {
  node: NodeId;
  total: number;
  own: number;
}

/** What is running now. Sent at most ~30 times a second. */
export interface ActivityMessage {
  type: 'activity';
  t: number;
  stacks: ThreadStack[];
  /** Nodes entered since the previous message, with how often. */
  touched: NodeCount[];
  /** Nodes left by an exception since the previous message (optional, added in 0.1). */
  errors?: NodeCount[];
  /** The newest exception per node among `errors`, when the source knows it (optional). */
  exceptions?: ExceptionInfo[];
  /** Time spent in calls that finished since the previous message (live mode, optional). */
  time?: NodeTime[];
}

/**
 * Replaces the run's call counts (heatmap, "only what ran"). Sent when a run starts, when the
 * webview reloads and when a replay seeks; later `activity` messages add their `touched` counts.
 * A count of 0 means the node was on a stack but no entry was counted (debug mode).
 */
export interface HeatResetMessage {
  type: 'heat/reset';
  counts: NodeCount[];
  /** Exceptions per node so far in the run (optional). */
  errors?: NodeCount[];
  /** The last exception per node so far in the run (optional). */
  exceptions?: ExceptionInfo[];
  /** Time per node so far in the run (optional). */
  time?: NodeTime[];
}

export const REPLAY_SPEEDS = [0.25, 0.5, 1, 2, 4, 8] as const;

/** The replay timeline. `active` false hides it; `available` shows the "Replay" button. */
export interface ReplayStateMessage {
  type: 'replay/state';
  active: boolean;
  available: boolean;
  /** Seconds from the start of the recording. */
  t: number;
  duration: number;
  playing: boolean;
  speed: number;
  label: string;
}

/** Progress of the static map: files mapped so far out of `total`. */
export interface MapStatusMessage {
  type: 'map/status';
  state: MapState;
  done?: number;
  total?: number;
}

export interface RevealMessage {
  type: 'reveal';
  node: NodeId;
}

/** How a function changed between two compared runs. */
export type ChangeKind =
  'failed' | 'new' | 'gone' | 'slower' | 'faster' | 'fixed' | 'renamed' | 'same';

export interface CompareChange {
  node: NodeId;
  /** The function's id in the earlier run, when it was renamed or moved since. */
  was?: NodeId;
  kind: ChangeKind;
  /** [before, after] */
  calls: [number, number];
  errors: [number, number];
  /** Own seconds, [before, after] (0 when a run has no timings). */
  own: [number, number];
}

/**
 * Shows (or, with `active` false, ends) a comparison of two runs on the map. The map itself
 * arrives as a normal graph/reset; this marks each changed function.
 */
export interface CompareMessage {
  type: 'compare';
  active: boolean;
  before?: string;
  after?: string;
  /** Slower/faster were decided by own time (else by calls). */
  byTime?: boolean;
  changes?: CompareChange[];
}

/** Opens the map's search box ("Find in Map", Ctrl+F while the map is focused). */
export interface FindMessage {
  type: 'find';
}

export type ExtToWebview =
  | InitMessage
  | GraphResetMessage
  | GraphPatchMessage
  | RunStateMessage
  | ActivityMessage
  | MapStatusMessage
  | RevealMessage
  | FindMessage
  | CompareMessage
  | HeatResetMessage
  | ReplayStateMessage;

// ---- webview → extension ----

export interface ReadyMessage {
  type: 'ready';
  protocol: number;
}

export interface OpenMessage {
  type: 'open';
  node: NodeId;
  /** 0-based line to select instead of the node's first line. */
  line?: number;
}

export interface ExpandMessage {
  type: 'expand' | 'collapse';
  file: NodeId;
}

/** Render rate of the map, sent about once a second while something is running. */
export interface PerfMessage {
  type: 'perf';
  fps: number;
}

export interface LogMessage {
  type: 'log';
  level: LogLevel;
  msg: string;
}

/** Timeline controls. `start` replays the last run; `close` returns to the workspace map. */
export type ReplayControlMessage =
  | {
      type:
        | 'replay/start'
        | 'replay/play'
        | 'replay/pause'
        | 'replay/close'
        | 'compare/start'
        | 'compare/close';
    }
  | { type: 'replay/seek'; t: number }
  | { type: 'replay/speed'; speed: number };

export type WebviewToExt =
  ReadyMessage | OpenMessage | ExpandMessage | PerfMessage | LogMessage | ReplayControlMessage;

// ---- guards ----
// Shallow but strict: enough to reject anything malformed without walking big payloads twice.

const LOG_LEVELS: ReadonlySet<string> = new Set<LogLevel>(['debug', 'info', 'warn', 'error']);
const MAP_STATES: ReadonlySet<string> = new Set<MapState>(['idle', 'mapping', 'no-folder']);
const RUN_MODES: ReadonlySet<string> = new Set<RunMode>([
  'idle',
  'debug',
  'live',
  'replay',
  'demo',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isArrayOf<T>(value: unknown, guard: (item: unknown) => item is T): value is T[] {
  return Array.isArray(value) && value.every(guard);
}

function isOptionalArrayOf<T>(value: unknown, guard: (item: unknown) => item is T): boolean {
  return value === undefined || isArrayOf(value, guard);
}

export function isMapNode(value: unknown): value is MapNode {
  if (!isRecord(value)) return false;
  const range = value['range'];
  return (
    isString(value['id']) &&
    (value['kind'] === 'file' || value['kind'] === 'function') &&
    isString(value['file']) &&
    isString(value['name']) &&
    (value['parent'] === undefined || isString(value['parent'])) &&
    (range === undefined ||
      (Array.isArray(range) && range.length === 2 && range.every((n) => typeof n === 'number')))
  );
}

export function isMapEdge(value: unknown): value is MapEdge {
  return (
    isRecord(value) &&
    isString(value['id']) &&
    isString(value['from']) &&
    isString(value['to']) &&
    (value['origin'] === 'static' || value['origin'] === 'runtime')
  );
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export function isThreadStack(value: unknown): value is ThreadStack {
  return (
    isRecord(value) &&
    typeof value['thread'] === 'number' &&
    (value['name'] === undefined || isString(value['name'])) &&
    isArrayOf(value['frames'], isString) &&
    (value['entered'] === undefined || isArrayOf(value['entered'], isNodeCount)) &&
    (value['line'] === undefined || isFiniteNumber(value['line']))
  );
}

export function isNodeCount(value: unknown): value is NodeCount {
  return isRecord(value) && isString(value['node']) && typeof value['count'] === 'number';
}

const CHANGE_KINDS: ReadonlySet<string> = new Set<ChangeKind>([
  'failed',
  'new',
  'gone',
  'slower',
  'faster',
  'fixed',
  'renamed',
  'same',
]);

const isPair = (value: unknown): value is [number, number] =>
  Array.isArray(value) && value.length === 2 && value.every(isFiniteNumber);

export function isCompareChange(value: unknown): value is CompareChange {
  return (
    isRecord(value) &&
    isString(value['node']) &&
    (value['was'] === undefined || isString(value['was'])) &&
    isString(value['kind']) &&
    CHANGE_KINDS.has(value['kind']) &&
    isPair(value['calls']) &&
    isPair(value['errors']) &&
    isPair(value['own'])
  );
}

export function isNodeTime(value: unknown): value is NodeTime {
  return (
    isRecord(value) &&
    isString(value['node']) &&
    isFiniteNumber(value['total']) &&
    isFiniteNumber(value['own'])
  );
}

export function isExceptionInfo(value: unknown): value is ExceptionInfo {
  return (
    isRecord(value) &&
    isString(value['node']) &&
    isString(value['type']) &&
    isString(value['message'])
  );
}

export function isExtToWebview(value: unknown): value is ExtToWebview {
  if (!isRecord(value)) return false;
  switch (value['type']) {
    case 'init':
      return typeof value['protocol'] === 'number' && isRecord(value['settings']);
    case 'graph/reset':
      return (
        isArrayOf(value['nodes'], isMapNode) &&
        isArrayOf(value['edges'], isMapEdge) &&
        isArrayOf(value['expanded'], isString)
      );
    case 'graph/patch':
      return (
        isOptionalArrayOf(value['addNodes'], isMapNode) &&
        isOptionalArrayOf(value['removeNodes'], isString) &&
        isOptionalArrayOf(value['addEdges'], isMapEdge) &&
        isOptionalArrayOf(value['removeEdges'], isString)
      );
    case 'run/state':
      return (
        isString(value['mode']) &&
        RUN_MODES.has(value['mode']) &&
        (value['label'] === undefined || isString(value['label']))
      );
    case 'activity':
      return (
        typeof value['t'] === 'number' &&
        isArrayOf(value['stacks'], isThreadStack) &&
        isArrayOf(value['touched'], isNodeCount) &&
        isOptionalArrayOf(value['errors'], isNodeCount) &&
        isOptionalArrayOf(value['exceptions'], isExceptionInfo) &&
        isOptionalArrayOf(value['time'], isNodeTime)
      );
    case 'heat/reset':
      return (
        isArrayOf(value['counts'], isNodeCount) &&
        isOptionalArrayOf(value['errors'], isNodeCount) &&
        isOptionalArrayOf(value['exceptions'], isExceptionInfo) &&
        isOptionalArrayOf(value['time'], isNodeTime)
      );
    case 'replay/state':
      return (
        typeof value['active'] === 'boolean' &&
        typeof value['available'] === 'boolean' &&
        isFiniteNumber(value['t']) &&
        isFiniteNumber(value['duration']) &&
        typeof value['playing'] === 'boolean' &&
        isFiniteNumber(value['speed']) &&
        isString(value['label'])
      );
    case 'map/status':
      return (
        isString(value['state']) &&
        MAP_STATES.has(value['state']) &&
        (value['done'] === undefined || typeof value['done'] === 'number') &&
        (value['total'] === undefined || typeof value['total'] === 'number')
      );
    case 'reveal':
      return isString(value['node']);
    case 'find':
      return true;
    case 'compare':
      return (
        typeof value['active'] === 'boolean' &&
        (value['before'] === undefined || isString(value['before'])) &&
        (value['after'] === undefined || isString(value['after'])) &&
        (value['byTime'] === undefined || typeof value['byTime'] === 'boolean') &&
        isOptionalArrayOf(value['changes'], isCompareChange)
      );
    default:
      return false;
  }
}

export function isWebviewToExt(value: unknown): value is WebviewToExt {
  if (!isRecord(value)) return false;
  switch (value['type']) {
    case 'ready':
      return typeof value['protocol'] === 'number';
    case 'open':
      return (
        isString(value['node']) && (value['line'] === undefined || isFiniteNumber(value['line']))
      );
    case 'expand':
    case 'collapse':
      return isString(value['file']);
    case 'perf':
      return typeof value['fps'] === 'number';
    case 'log':
      return isString(value['level']) && LOG_LEVELS.has(value['level']) && isString(value['msg']);
    case 'replay/start':
    case 'replay/play':
    case 'replay/pause':
    case 'replay/close':
    case 'compare/start':
    case 'compare/close':
      return true;
    case 'replay/seek':
      return isFiniteNumber(value['t']);
    case 'replay/speed':
      return isFiniteNumber(value['speed']) && value['speed'] > 0;
    default:
      return false;
  }
}
