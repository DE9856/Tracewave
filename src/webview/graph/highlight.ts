import type cytoscape from 'cytoscape';
import { edgeId, type NodeId } from '../../shared/model';
import type { ActivityMessage } from '../../shared/protocol';

export const FADE_MS = 1500;

/** How far the glow reaches beyond a node's box, in screen pixels at zoom 1. */
const GLOW_PAD = 5;

/**
 * Draws activity on its own canvas above Cytoscape, so the graph canvas never redraws for
 * activity: on big graphs a full Cytoscape redraw costs 100+ ms, while this overlay only touches
 * the few nodes and edges that are running. The cost scales with activity, not graph size.
 *
 * - top frame of each stack: strong glow and ring ("active")
 * - other frames: ring ("on stack"); edges between consecutive frames: animated dashes
 * - every node that ran glows, fading to nothing over FADE_MS
 */
export class HighlightEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly lastSeen = new Map<NodeId, number>();
  private active = new Set<NodeId>();
  private onStack = new Set<NodeId>();
  private stackEdges: [NodeId, NodeId][] = [];
  private dashOffset = 0;
  private frame = 0;
  private draws = 0;
  private readonly reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  private readonly resizeObserver: ResizeObserver;
  private readonly onRender = (): void => this.schedule();

  constructor(
    private readonly cy: cytoscape.Core,
    container: HTMLElement,
    /** Maps any node id to the visible node standing in for it. */
    private readonly resolve: (id: NodeId) => NodeId | undefined,
    private readonly accent: () => string,
  ) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'activity-overlay';
    this.canvas.setAttribute('aria-hidden', 'true');
    container.appendChild(this.canvas);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Tracewave: 2D canvas unavailable');
    this.ctx = ctx;
    this.resizeObserver = new ResizeObserver(() => this.resize(container));
    this.resizeObserver.observe(container);
    this.resize(container);
    // Pan, zoom, layout and drag move nodes: redraw the overlay after Cytoscape renders.
    cy.on('render', this.onRender);
  }

  apply(activity: Pick<ActivityMessage, 'stacks' | 'touched'>): void {
    const now = performance.now();
    const active = new Set<NodeId>();
    const onStack = new Set<NodeId>();
    const edges = new Map<string, [NodeId, NodeId]>();

    for (const stack of activity.stacks) {
      const frames: NodeId[] = [];
      for (const id of stack.frames) {
        const rep = this.resolve(id);
        // Consecutive frames in one collapsed file become a single node.
        if (rep !== undefined && rep !== frames[frames.length - 1]) frames.push(rep);
      }
      const [top, ...rest] = frames;
      if (top !== undefined) active.add(top);
      for (const id of rest) onStack.add(id);
      for (let i = 0; i + 1 < frames.length; i++) {
        const callee = frames[i];
        const caller = frames[i + 1];
        if (callee !== undefined && caller !== undefined) {
          edges.set(edgeId(caller, callee), [caller, callee]);
        }
      }
    }
    for (const id of active) onStack.delete(id);
    for (const { node } of activity.touched) {
      const rep = this.resolve(node);
      if (rep !== undefined) this.lastSeen.set(rep, now);
    }
    for (const id of active) this.lastSeen.set(id, now);

    this.active = active;
    this.onStack = onStack;
    this.stackEdges = [...edges.values()];
    this.schedule();
  }

  /** Frames drawn since the last call. */
  takeDrawCount(): number {
    const count = this.draws;
    this.draws = 0;
    return count;
  }

  /** Removes every highlight, e.g. when the graph or its expansion changes. */
  clear(): void {
    this.lastSeen.clear();
    this.active.clear();
    this.onStack.clear();
    this.stackEdges = [];
    this.schedule();
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.cy.off('render', this.onRender);
    this.resizeObserver.disconnect();
    this.canvas.remove();
  }

  private schedule(): void {
    if (this.frame === 0) this.frame = requestAnimationFrame(this.draw);
  }

  private resize(container: HTMLElement): void {
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(container.clientWidth * ratio));
    this.canvas.height = Math.max(1, Math.round(container.clientHeight * ratio));
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.schedule();
  }

  private readonly draw = (): void => {
    this.frame = 0;
    this.draws++;
    const ctx = this.ctx;
    const now = performance.now();
    const zoom = this.cy.zoom();
    const accent = this.accent();
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    let animating = false;

    // Stack edges first, so node glows sit on top of their ends.
    if (this.stackEdges.length > 0) {
      if (!this.reduceMotion) {
        this.dashOffset = (this.dashOffset - 0.6) % 1000;
        animating = true;
      }
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.lineWidth = Math.max(1.5, 2.5 * zoom);
      ctx.setLineDash([6 * zoom + 2, 4 * zoom + 2]);
      ctx.lineDashOffset = this.dashOffset;
      ctx.beginPath();
      for (const [from, to] of this.stackEdges) {
        const edge = this.cy.getElementById(edgeId(from, to));
        if (edge.empty() || !edge.isEdge()) continue;
        const a = edge.renderedSourceEndpoint();
        const b = edge.renderedTargetEndpoint();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
      ctx.restore();
    }

    for (const [id, seen] of this.lastSeen) {
      const isActive = this.active.has(id);
      const heat = isActive ? 1 : 1 - (now - seen) / FADE_MS;
      if (heat <= 0) {
        if (!this.onStack.has(id)) this.lastSeen.delete(id);
        continue;
      }
      if (isActive) continue; // drawn last, on top
      animating = true;
      this.glow(id, accent, zoom, heat);
    }
    for (const id of this.onStack) {
      if (!this.active.has(id)) this.ring(id, accent, zoom);
    }
    for (const id of this.active) this.highlightActive(id, accent, zoom);

    if (animating) this.schedule();
  };

  private box(id: NodeId): cytoscape.BoundingBox12 | undefined {
    const ele = this.cy.getElementById(id);
    if (ele.empty() || !ele.isNode() || !ele.visible()) return undefined;
    return ele.renderedBoundingBox({ includeLabels: false, includeOverlays: false });
  }

  /** Fading trail: a soft, thin glow whose strength is `heat` (0..1). */
  private glow(id: NodeId, color: string, zoom: number, heat: number): void {
    const bb = this.box(id);
    if (!bb) return;
    const ctx = this.ctx;
    const pad = GLOW_PAD * zoom;
    ctx.save();
    ctx.globalAlpha = Math.min(1, Math.max(0, heat * 0.45));
    ctx.shadowColor = color;
    ctx.shadowBlur = 8 * clampZoom(zoom);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, 1.5 * zoom);
    roundedBox(ctx, bb, pad, 6 * zoom);
    ctx.stroke();
    ctx.restore();
  }

  /** The running function: tinted fill, thick ring and a strong double glow. */
  private highlightActive(id: NodeId, color: string, zoom: number): void {
    const bb = this.box(id);
    if (!bb) return;
    const ctx = this.ctx;
    const pad = GLOW_PAD * zoom;
    ctx.save();
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = color;
    roundedBox(ctx, bb, 0, 4 * zoom);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.shadowColor = color;
    ctx.shadowBlur = 22 * clampZoom(zoom);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2.5, 3.5 * zoom);
    roundedBox(ctx, bb, pad, 6 * zoom);
    ctx.stroke();
    ctx.stroke(); // a second pass doubles the glow
    ctx.restore();
  }

  private ring(id: NodeId, color: string, zoom: number): void {
    const bb = this.box(id);
    if (!bb) return;
    const ctx = this.ctx;
    const pad = 2 * zoom;
    ctx.save();
    ctx.globalAlpha = 0.85;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, 1.5 * zoom);
    roundedBox(ctx, bb, pad, 5 * zoom);
    ctx.stroke();
    ctx.restore();
  }
}

function clampZoom(zoom: number): number {
  return Math.min(1.5, Math.max(0.5, zoom));
}

function roundedBox(
  ctx: CanvasRenderingContext2D,
  bb: cytoscape.BoundingBox12,
  pad: number,
  radius: number,
): void {
  ctx.beginPath();
  ctx.roundRect(bb.x1 - pad, bb.y1 - pad, bb.x2 - bb.x1 + 2 * pad, bb.y2 - bb.y1 + 2 * pad, radius);
}
