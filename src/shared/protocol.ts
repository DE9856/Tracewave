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
  /** Top first. */
  frames: NodeId[];
}

/** What is running now. Sent at most ~30 times a second. */
export interface ActivityMessage {
  type: 'activity';
  t: number;
  stacks: ThreadStack[];
  /** Nodes entered since the previous message, with how often. */
  touched: { node: NodeId; count: number }[];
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

export type ExtToWebview =
  | InitMessage
  | GraphResetMessage
  | GraphPatchMessage
  | RunStateMessage
  | ActivityMessage
  | MapStatusMessage
  | RevealMessage;

// ---- webview → extension ----

export interface ReadyMessage {
  type: 'ready';
  protocol: number;
}

export interface OpenMessage {
  type: 'open';
  node: NodeId;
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

export type WebviewToExt = ReadyMessage | OpenMessage | ExpandMessage | PerfMessage | LogMessage;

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

function isThreadStack(value: unknown): value is ThreadStack {
  return (
    isRecord(value) && typeof value['thread'] === 'number' && isArrayOf(value['frames'], isString)
  );
}

function isTouched(value: unknown): value is { node: NodeId; count: number } {
  return isRecord(value) && isString(value['node']) && typeof value['count'] === 'number';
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
        isArrayOf(value['touched'], isTouched)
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
      return isString(value['node']);
    case 'expand':
    case 'collapse':
      return isString(value['file']);
    case 'perf':
      return typeof value['fps'] === 'number';
    case 'log':
      return isString(value['level']) && LOG_LEVELS.has(value['level']) && isString(value['msg']);
    default:
      return false;
  }
}
