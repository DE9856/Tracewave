// Demo data for phase 1: a hardcoded graph of test/fixtures/py-basic, a synthetic graph for
// performance checks, and a random walk that produces fake activity. Pure; no vscode.

import { edgeId, type Graph, type MapEdge, type MapNode, type NodeId } from '../shared/model';
import type { ThreadStack } from '../shared/protocol';

/** Small deterministic PRNG (mulberry32), so demos and tests are repeatable. */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function file(path: string): MapNode {
  return { id: path, kind: 'file', file: path, name: path };
}

function fn(path: string, qualname: string, start: number, end: number): MapNode {
  return {
    id: `${path}::${qualname}`,
    kind: 'function',
    file: path,
    range: [start, end],
    parent: path,
    name: qualname,
  };
}

function call(from: NodeId, to: NodeId): MapEdge {
  return { id: edgeId(from, to), from, to, origin: 'static' };
}

/** The call graph of test/fixtures/py-basic, as phase 2 will compute it. Lines are 0-based. */
export function pyBasicGraph(): Graph {
  const main = 'main.py';
  const orders = 'shop/orders.py';
  const pricing = 'shop/pricing.py';
  const report = 'shop/report.py';
  const id = (path: string, qualname: string): NodeId => `${path}::${qualname}`;
  return {
    nodes: [
      file(main),
      fn(main, 'main', 6, 9),
      file(orders),
      fn(orders, 'Order.subtotal', 14, 15),
      fn(orders, 'load_orders', 18, 19),
      fn(orders, 'parse_line', 22, 24),
      file(pricing),
      fn(pricing, 'total', 8, 10),
      fn(pricing, 'apply_discount', 13, 14),
      fn(pricing, 'tax', 17, 18),
      file(report),
      fn(report, 'Formatter.__init__', 7, 8),
      fn(report, 'Formatter.money', 10, 11),
      fn(report, 'Formatter.row', 13, 15),
      fn(report, 'summarize', 18, 22),
      fn(report, 'print_report', 25, 29),
    ],
    edges: [
      call(id(main, 'main'), id(orders, 'load_orders')),
      call(id(main, 'main'), id(report, 'summarize')),
      call(id(main, 'main'), id(report, 'print_report')),
      call(id(orders, 'load_orders'), id(orders, 'parse_line')),
      call(id(report, 'summarize'), id(pricing, 'total')),
      call(id(pricing, 'total'), id(orders, 'Order.subtotal')),
      call(id(pricing, 'total'), id(pricing, 'apply_discount')),
      call(id(pricing, 'total'), id(pricing, 'tax')),
      call(id(report, 'print_report'), id(report, 'Formatter.__init__')),
      call(id(report, 'print_report'), id(report, 'Formatter.row')),
      call(id(report, 'Formatter.row'), id(report, 'Formatter.money')),
    ],
  };
}

export interface SyntheticOptions {
  files: number;
  functionsPerFile: number;
  /** Average outgoing calls per function. */
  callsPerFunction: number;
  seed?: number;
}

/** A random but repeatable graph for performance checks. Its files do not exist on disk. */
export function syntheticGraph(options: SyntheticOptions): Graph {
  const rng = createRng(options.seed ?? 1);
  const nodes: MapNode[] = [];
  const functions: MapNode[] = [];
  for (let f = 0; f < options.files; f++) {
    const path = `pkg${Math.floor(f / 10)}/module_${f}.py`;
    nodes.push(file(path));
    for (let k = 0; k < options.functionsPerFile; k++) {
      const node = fn(path, `func_${f}_${k}`, k * 6, k * 6 + 4);
      nodes.push(node);
      functions.push(node);
    }
  }
  const edges = new Map<string, MapEdge>();
  for (const [i, from] of functions.entries()) {
    const calls = Math.round(rng() * 2 * options.callsPerFunction);
    for (let c = 0; c < calls; c++) {
      // Mostly local calls (same or nearby file), some long-range ones.
      const local = rng() < 0.7;
      const span = local ? options.functionsPerFile * 3 : functions.length;
      const j = Math.min(functions.length - 1, Math.max(0, i + Math.floor((rng() - 0.3) * span)));
      const to = functions[j];
      if (!to || to.id === from.id) continue;
      const e = call(from.id, to.id);
      edges.set(e.id, e);
    }
  }
  return { nodes, edges: [...edges.values()] };
}

export interface DemoTick {
  stacks: ThreadStack[];
  touched: { node: NodeId; count: number }[];
}

/**
 * Walks the call graph like a running program: pushes a random callee or returns, one thread per
 * walker. Each tick() takes a few steps and reports the stacks and the functions entered.
 */
export class DemoWalker {
  private readonly callees = new Map<NodeId, NodeId[]>();
  private readonly roots: NodeId[];
  private readonly rng: () => number;
  private readonly stacks: NodeId[][];
  private readonly maxDepth: number;

  constructor(graph: Graph, options: { threads?: number; seed?: number; maxDepth?: number } = {}) {
    this.rng = createRng(options.seed ?? 7);
    this.maxDepth = options.maxDepth ?? 10;
    const functions = graph.nodes.filter((n) => n.kind === 'function').map((n) => n.id);
    const called = new Set<NodeId>();
    for (const edge of graph.edges) {
      const list = this.callees.get(edge.from);
      if (list) list.push(edge.to);
      else this.callees.set(edge.from, [edge.to]);
      called.add(edge.to);
    }
    const uncalled = functions.filter((id) => !called.has(id) && this.callees.has(id));
    this.roots = uncalled.length > 0 ? uncalled : functions;
    this.stacks = Array.from({ length: options.threads ?? 1 }, () => []);
  }

  get isEmpty(): boolean {
    return this.roots.length === 0;
  }

  tick(steps = 2): DemoTick {
    const touched = new Map<NodeId, number>();
    const enter = (stack: NodeId[], id: NodeId): void => {
      stack.push(id);
      touched.set(id, (touched.get(id) ?? 0) + 1);
    };
    for (const stack of this.stacks) {
      for (let s = 0; s < steps; s++) {
        const top = stack[stack.length - 1];
        if (top === undefined) {
          const root = this.pick(this.roots);
          if (root !== undefined) enter(stack, root);
          continue;
        }
        const callees = this.callees.get(top) ?? [];
        if (callees.length > 0 && stack.length < this.maxDepth && this.rng() < 0.55) {
          const next = this.pick(callees);
          if (next !== undefined) enter(stack, next);
        } else {
          stack.pop();
        }
      }
    }
    return {
      stacks: this.stacks.map((stack, i) => ({ thread: i + 1, frames: [...stack].reverse() })),
      touched: [...touched].map(([node, count]) => ({ node, count })),
    };
  }

  private pick<T>(items: readonly T[]): T | undefined {
    return items[Math.floor(this.rng() * items.length)];
  }
}
