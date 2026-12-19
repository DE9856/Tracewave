// Maps (file, line) to a graph node: the innermost function whose range contains the line, else the
// file node. Every runtime source (static calls, debugger frames, tracer events) resolves this way,
// so naming differences between languages and runtimes don't matter.

import type { MapNode, NodeId } from '../shared/model';

interface Span {
  id: NodeId;
  start: number;
  end: number;
}

export class Resolver {
  private readonly byFile = new Map<string, Span[]>();
  private readonly fileNodes = new Map<string, NodeId>();
  private readonly ids = new Set<NodeId>();

  constructor(nodes: Iterable<MapNode>) {
    for (const node of nodes) {
      this.ids.add(node.id);
      if (node.kind === 'file') {
        this.fileNodes.set(node.file, node.id);
        continue;
      }
      if (!node.range) continue;
      const spans = this.byFile.get(node.file);
      const span = { id: node.id, start: node.range[0], end: node.range[1] };
      if (spans) spans.push(span);
      else this.byFile.set(node.file, [span]);
    }
  }

  has(id: NodeId): boolean {
    return this.ids.has(id);
  }

  /** The innermost function containing `line` (0-based) in `file` (workspace-relative). */
  functionAt(file: string, line: number): NodeId | undefined {
    let best: Span | undefined;
    for (const span of this.byFile.get(file) ?? []) {
      if (line < span.start || line > span.end) continue;
      if (!best || span.end - span.start < best.end - best.start) best = span;
    }
    return best?.id;
  }

  /** The function at `line`, else the file's node, else undefined (file not on the map). */
  resolve(file: string, line: number): NodeId | undefined {
    return this.functionAt(file, line) ?? this.fileNodes.get(file);
  }
}
