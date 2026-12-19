// Maps (file, line) to a graph node: the innermost function whose range contains the line, else the
// file node. Every runtime source (static calls, debugger frames, tracer events) resolves this way,
// so naming differences between languages and runtimes don't matter.

import type { MapNode, NodeId } from '../shared/model';

interface Span {
  id: NodeId;
  /** Last part of the qualified name (`total` for `Cart.total`). */
  short: string;
  start: number;
  end: number;
}

/** How far below a code object's first line its `def` may be (decorators come first). */
const DECORATOR_LINES = 20;

function shortName(qualname: string): string {
  return qualname.slice(qualname.lastIndexOf('.') + 1);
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
      const span = {
        id: node.id,
        short: shortName(node.name),
        start: node.range[0],
        end: node.range[1],
      };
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

  /**
   * The node for a runtime code object: its file, first line (0-based; for Python the first
   * decorator) and qualified name (`Cart.total`, `main.<locals>.helper`, `<module>`, `<lambda>`).
   * A function with the same short name wins when it contains the line or starts just below it;
   * anonymous code (`<lambda>`, comprehensions) belongs to the function around it.
   */
  resolveCode(file: string, line: number, qualname: string): NodeId | undefined {
    if (qualname === '<module>') return this.fileNodes.get(file);
    const short = shortName(qualname);
    if (!short.startsWith('<')) {
      let best: Span | undefined;
      for (const span of this.byFile.get(file) ?? []) {
        if (span.short !== short) continue;
        const contains = line >= span.start && line <= span.end;
        const below = span.start >= line && span.start - line <= DECORATOR_LINES;
        if (!contains && !below) continue;
        // Prefer the closest start (innermost or nearest def).
        if (!best || Math.abs(span.start - line) < Math.abs(best.start - line)) best = span;
      }
      if (best) return best.id;
    }
    return this.resolve(file, line);
  }

  /** The function at `line`, else the file's node, else undefined (file not on the map). */
  resolve(file: string, line: number): NodeId | undefined {
    return this.functionAt(file, line) ?? this.fileNodes.get(file);
  }
}
