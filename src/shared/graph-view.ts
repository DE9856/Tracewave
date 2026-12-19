// What the map shows for a given set of expanded files. Pure: used by the webview now and by the
// core's file-level view later.
//
// - Every non-external file is shown. Functions are shown only inside expanded files.
// - Each node has a "representative": itself when visible, otherwise its file. Edges are re-routed
//   to representatives, self-loops dropped and duplicates merged (weights add up).

import { edgeId, type Graph, type MapEdge, type MapNode, type NodeId } from './model';

export interface VisibleNode {
  id: NodeId;
  kind: 'file' | 'function';
  label: string;
  parent?: NodeId;
  /** File nodes: true when its functions are hidden. */
  collapsed: boolean;
  /** File nodes: number of functions inside. */
  childCount: number;
}

export interface VisibleEdge {
  id: string;
  source: NodeId;
  target: NodeId;
  weight: number;
  /** `runtime` only when every merged edge was seen only at runtime. */
  origin: MapEdge['origin'];
}

export interface VisibleGraph {
  nodes: VisibleNode[];
  edges: VisibleEdge[];
}

/** Narrows what the map shows. Both parts are optional and combine. */
export interface NodeFilter {
  /** Only files in this folder (POSIX, workspace-relative; '' = files at the root). */
  folder?: string;
  /** Only these nodes and the files that contain them ("only what ran"). */
  only?: ReadonlySet<NodeId>;
}

/** Whether a POSIX workspace-relative path lies in `folder` ('' = directly at the root). */
export function inFolder(path: string, folder: string): boolean {
  if (folder === '') return !path.includes('/');
  return path.startsWith(`${folder}/`);
}

export class GraphIndex {
  private readonly nodes = new Map<NodeId, MapNode>();
  private readonly children = new Map<NodeId, MapNode[]>();
  private readonly edges = new Map<string, MapEdge>();

  constructor(graph: Graph) {
    for (const node of graph.nodes) this.addNode(node);
    for (const edge of graph.edges) this.addEdge(edge);
  }

  get(id: NodeId): MapNode | undefined {
    return this.nodes.get(id);
  }

  has(id: NodeId): boolean {
    return this.nodes.has(id);
  }

  /** Every node, files and functions. */
  all(): IterableIterator<MapNode> {
    return this.nodes.values();
  }

  files(): MapNode[] {
    return [...this.nodes.values()].filter((n) => n.kind === 'file' && !n.external);
  }

  childrenOf(file: NodeId): readonly MapNode[] {
    return this.children.get(file) ?? [];
  }

  allEdges(): MapEdge[] {
    return [...this.edges.values()];
  }

  addNode(node: MapNode): void {
    this.removeNode(node.id);
    this.nodes.set(node.id, node);
    if (node.parent !== undefined) {
      const list = this.children.get(node.parent);
      if (list) list.push(node);
      else this.children.set(node.parent, [node]);
    }
  }

  removeNode(id: NodeId): void {
    const node = this.nodes.get(id);
    if (!node) return;
    this.nodes.delete(id);
    if (node.parent !== undefined) {
      const list = this.children.get(node.parent);
      if (list) {
        const at = list.findIndex((n) => n.id === id);
        if (at >= 0) list.splice(at, 1);
      }
    }
  }

  addEdge(edge: MapEdge): void {
    this.edges.set(edge.id, edge);
  }

  removeEdge(id: string): void {
    this.edges.delete(id);
  }

  /** The visible node standing in for `id`, or undefined if neither it nor its file is shown. */
  representative(id: NodeId, expanded: ReadonlySet<NodeId>): NodeId | undefined {
    const node = this.nodes.get(id);
    if (!node || node.external) return undefined;
    if (node.kind === 'file') return node.id;
    if (node.parent === undefined) return node.id;
    const parent = this.nodes.get(node.parent);
    if (!parent || parent.external) return undefined;
    return expanded.has(parent.id) ? node.id : parent.id;
  }

  /**
   * Folders that hold mapped files, up to `depth` levels deep, sorted. '' stands for files at
   * the root and is listed only when there are some.
   */
  folders(depth = 2): string[] {
    const folders = new Set<string>();
    for (const file of this.files()) {
      const parts = file.file.split('/').slice(0, -1);
      if (parts.length === 0) folders.add('');
      for (let i = 1; i <= Math.min(depth, parts.length); i++) {
        folders.add(parts.slice(0, i).join('/'));
      }
    }
    return [...folders].sort();
  }

  visible(expanded: ReadonlySet<NodeId>, filter: NodeFilter = {}): VisibleGraph {
    const nodes: VisibleNode[] = [];
    const { folder, only } = filter;
    for (const file of this.files()) {
      if (folder !== undefined && !inFolder(file.file, folder)) continue;
      const kids = this.childrenOf(file.id).filter(
        (n) => !n.external && (only === undefined || only.has(n.id)),
      );
      if (only !== undefined && kids.length === 0 && !only.has(file.id)) continue;
      const isOpen = expanded.has(file.id) && kids.length > 0;
      nodes.push({
        id: file.id,
        kind: 'file',
        label: file.name,
        collapsed: !isOpen,
        childCount: kids.length,
      });
      if (!isOpen) continue;
      for (const fn of kids) {
        nodes.push({
          id: fn.id,
          kind: 'function',
          label: fn.name,
          parent: file.id,
          collapsed: false,
          childCount: 0,
        });
      }
    }
    // Functions whose file is unknown are shown on their own.
    for (const node of this.nodes.values()) {
      if (
        node.kind === 'function' &&
        node.parent === undefined &&
        !node.external &&
        (folder === undefined || inFolder(node.file, folder)) &&
        (only === undefined || only.has(node.id))
      ) {
        nodes.push({
          id: node.id,
          kind: 'function',
          label: node.name,
          collapsed: false,
          childCount: 0,
        });
      }
    }

    const shown = new Set(nodes.map((n) => n.id));
    const merged = new Map<string, VisibleEdge>();
    for (const edge of this.edges.values()) {
      const source = this.representative(edge.from, expanded);
      const target = this.representative(edge.to, expanded);
      if (source === undefined || target === undefined || source === target) continue;
      if (!shown.has(source) || !shown.has(target)) continue;
      const id = edgeId(source, target);
      const weight = edge.weight ?? 1;
      const existing = merged.get(id);
      if (existing) {
        existing.weight += weight;
        if (edge.origin === 'static') existing.origin = 'static';
      } else {
        merged.set(id, { id, source, target, weight, origin: edge.origin });
      }
    }
    return { nodes, edges: [...merged.values()] };
  }
}
