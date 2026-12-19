// The one graph shape every source feeds into (PLAN.md §3). Imported by both bundles.

/** `"<posix workspace-relative path>::<qualname>"` for functions, `"<path>"` for files. */
export type NodeId = string;

export interface MapNode {
  id: NodeId;
  kind: 'file' | 'function';
  /** POSIX, workspace-relative. */
  file: string;
  /** 0-based first and last line (functions). */
  range?: [number, number];
  /** The file node that contains a function. */
  parent?: NodeId;
  /** Display name: qualname for functions, path for files. */
  name: string;
  /** Outside the workspace (hidden by default). */
  external?: boolean;
}

export interface MapEdge {
  id: string;
  from: NodeId;
  to: NodeId;
  origin: 'static' | 'runtime';
  weight?: number;
}

export interface Graph {
  nodes: MapNode[];
  edges: MapEdge[];
}

export interface RunEvent {
  t: number;
  kind: 'enter' | 'return' | 'pause';
  node: NodeId;
  thread: number;
  line?: number;
}

/** One entry of a call stack; stacks are Frame[] with the top first. */
export interface Frame {
  node: NodeId;
  line?: number;
}

export function edgeId(from: NodeId, to: NodeId): string {
  return `${from}->${to}`;
}
