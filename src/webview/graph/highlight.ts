import type cytoscape from 'cytoscape';
import {
  formatSeconds,
  heatLevel,
  ThreadColours,
  type ChangeMark,
} from '../../shared/activity-view';
import { edgeId, type NodeId } from '../../shared/model';
import type { ActivityMessage, ExceptionInfo } from '../../shared/protocol';
import type { Stall, StallKind } from '../../shared/stall-detector';
import { onScale, withAlpha, type ThemeColors } from './theme';
import { cutRect, formatCount } from './underlay';

export const FADE_MS = 1500;
const RIPPLE_MS = 450;
const PULSE_MS = 1100;

/** How much the overlay draws, from the node count, zoom and contrast settings. */
type Quality = 'full' | 'reduced' | 'minimal';

interface Point {
  x: number;
  y: number;
}

/**
 * Draws activity on its own canvas above Cytoscape, so the graph canvas never redraws while code
 * runs (a full Cytoscape redraw costs 100+ ms on big graphs). Cost scales with activity, not
 * graph size, and effects drop away as the map grows or zooms out:
 *
 * - the running path: each stack's calls in its thread's colour, with light particles
 * - the running function: tinted, white outline, bloom and a pulse ring
 * - recently run functions cool from green to grey over FADE_MS
 * - call counters and status LEDs on chips; heat bars when the heatmap is on
 * - functions left by an exception: red outline, red LED, "!n" counter and a badge with the
 *   exception's type beside the chip
 * - brackets on modules with code running, a reticle on the hovered node, a ripple on click
 */
export class HighlightEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly lastSeen = new Map<NodeId, number>();
  private readonly lastColour = new Map<NodeId, number>();
  private active = new Map<NodeId, number>();
  private onStack = new Map<NodeId, number>();
  private stackEdges: { from: NodeId; to: NodeId; colour: number }[] = [];
  readonly threadColours = new ThreadColours();
  private heat: ReadonlyMap<NodeId, number> = new Map();
  private heatOn = false;
  /** Own time per node, in microseconds; with `byTime`, bars and counters show it. */
  private ownTime: ReadonlyMap<NodeId, number> = new Map();
  private byTime = false;
  private errors: ReadonlyMap<NodeId, number> = new Map();
  private exceptions: ReadonlyMap<NodeId, ExceptionInfo> = new Map();
  /** Comparing two runs: how each changed function is marked. */
  private marks: ReadonlyMap<NodeId, ChangeMark> = new Map();
  /** Functions that look stuck or looping. */
  private stuck = new Map<NodeId, { seconds: number; kind: StallKind; line?: number }>();
  private hovered: NodeId | undefined;
  private ripples: { x: number; y: number; at: number }[] = [];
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
    private readonly colors: () => ThemeColors,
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
    const active = new Map<NodeId, number>();
    const onStack = new Map<NodeId, number>();
    const edges = new Map<string, { from: NodeId; to: NodeId; colour: number }>();

    for (const stack of activity.stacks) {
      const colour = this.threadColours.of(stack.thread);
      const frames: NodeId[] = [];
      for (const id of stack.frames) {
        const rep = this.resolve(id);
        // Consecutive frames in one collapsed file become a single node.
        if (rep !== undefined && rep !== frames[frames.length - 1]) frames.push(rep);
      }
      const [top, ...rest] = frames;
      // Earlier stacks (the chosen or main thread) win when threads share a node.
      if (top !== undefined && !active.has(top)) active.set(top, colour);
      for (const id of rest) if (!onStack.has(id)) onStack.set(id, colour);
      for (let i = 0; i + 1 < frames.length; i++) {
        const callee = frames[i] as NodeId;
        const caller = frames[i + 1] as NodeId;
        const id = edgeId(caller, callee);
        if (!edges.has(id)) edges.set(id, { from: caller, to: callee, colour });
      }
      for (const id of frames) this.lastColour.set(id, colour);
    }
    for (const id of active.keys()) onStack.delete(id);
    for (const { node } of activity.touched) {
      const rep = this.resolve(node);
      if (rep !== undefined) this.lastSeen.set(rep, now);
    }
    for (const id of active.keys()) this.lastSeen.set(id, now);

    this.active = active;
    this.onStack = onStack;
    this.stackEdges = [...edges.values()];
    this.schedule();
  }

  /** Visible nodes on a stack right now (running or calling). */
  running(): NodeId[] {
    return [...this.active.keys(), ...this.onStack.keys()];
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

  /** Call counts (read on every draw; call `redraw` after changing them). */
  /** Own time per node in microseconds, and whether the heatmap and counters show time. */
  setTimes(ownMicros: ReadonlyMap<NodeId, number>, byTime: boolean): void {
    this.ownTime = ownMicros;
    this.byTime = byTime;
    this.schedule();
  }

  setHeat(heat: ReadonlyMap<NodeId, number>, on: boolean): void {
    this.heat = heat;
    this.heatOn = on;
    this.schedule();
  }

  /** Exceptions per node (read on every draw; call `redraw` after changing them). */
  setErrors(errors: ReadonlyMap<NodeId, number>): void {
    this.errors = errors;
    this.schedule();
  }

  /** The last exception per node, for the type badges (call `redraw` after changing them). */
  /** Marks for a comparison of two runs (empty to clear). */
  setMarks(marks: ReadonlyMap<NodeId, ChangeMark>): void {
    this.marks = marks;
    this.schedule();
  }

  setExceptions(exceptions: ReadonlyMap<NodeId, ExceptionInfo>): void {
    this.exceptions = exceptions;
    this.schedule();
  }

  /** Functions that look stuck or looping; an empty list clears the warnings. */
  setStuck(stalls: readonly Stall[]): void {
    const next = new Map<NodeId, { seconds: number; kind: StallKind; line?: number }>();
    for (const s of stalls) {
      const rep = this.resolve(s.node);
      // Longest first: the first stall on a node wins. The line only fits its own chip.
      if (rep === undefined || next.has(rep)) continue;
      const entry: { seconds: number; kind: StallKind; line?: number } = {
        seconds: s.ms / 1000,
        kind: s.kind,
      };
      if (s.line !== undefined && rep === s.node) entry.line = s.line;
      next.set(rep, entry);
    }
    if (next.size === 0 && this.stuck.size === 0) return;
    this.stuck = next;
    this.schedule();
  }

  setHovered(id: NodeId | undefined): void {
    if (this.hovered === id) return;
    this.hovered = id;
    this.schedule();
  }

  /** A click ripple at rendered position (x, y). */
  ripple(x: number, y: number): void {
    if (this.reduceMotion || this.colors().highContrast) return;
    this.ripples.push({ x, y, at: performance.now() });
    this.schedule();
  }

  /** Milliseconds since `id` (or the node standing in for it) last ran, if it did recently. */
  sinceRan(id: NodeId): number | undefined {
    const rep = this.resolve(id);
    const seen = rep === undefined ? undefined : this.lastSeen.get(rep);
    return seen === undefined ? undefined : performance.now() - seen;
  }

  redraw(): void {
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

  private quality(zoom: number): Quality {
    const n = this.cy.nodes().length;
    if (this.colors().highContrast) return 'minimal';
    if (n <= 600 && zoom >= 0.55) return 'full';
    if (n <= 2500 && zoom >= 0.25) return 'reduced';
    return 'minimal';
  }

  private readonly draw = (): void => {
    this.frame = 0;
    this.draws++;
    const ctx = this.ctx;
    const now = performance.now();
    const zoom = this.cy.zoom();
    const c = this.colors();
    const q = this.quality(zoom);
    const motion = !this.reduceMotion && q !== 'minimal';
    const colour = (index: number | undefined): string => c.threads[index ?? 0] ?? c.path;
    const ratio = window.devicePixelRatio || 1;
    ctx.clearRect(0, 0, this.canvas.width / ratio, this.canvas.height / ratio);
    let animating = false;

    // Per visible node (a collapsed file sums its functions).
    const counts = this.rollUp(this.heat);
    const errors = this.rollUp(this.errors);
    // What the heat bars measure: calls, or own time.
    const metric = this.byTime ? this.rollUp(this.ownTime) : counts;
    let maxMetric = 0;
    for (const v of metric.values()) maxMetric = Math.max(maxMetric, v);

    // 1. Brackets on modules where code is running.
    const hot = new Set<NodeId>();
    for (const id of [...this.active.keys(), ...this.onStack.keys()]) {
      const parent = this.cy.getElementById(id).parent();
      if (parent.nonempty()) hot.add(parent.first().id());
    }
    for (const id of hot) {
      const bb = this.box(id, true);
      if (bb) {
        const s = 9 * clamp(zoom);
        brackets(
          ctx,
          bb.x1 - 4,
          bb.y1 - 4,
          bb.x2 - bb.x1 + 8,
          bb.y2 - bb.y1 + 8,
          s,
          withAlpha(c.text, 0.7),
        );
      }
    }

    // 2. The running path: each stack's calls, with particles moving caller → callee.
    for (const { from, to, colour: index } of this.stackEdges) {
      const pts = this.edgePath(from, to);
      if (!pts) continue;
      const col = colour(index);
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(1.4, 1.8 * zoom);
      if (q === 'full') {
        ctx.shadowColor = col;
        ctx.shadowBlur = 6;
      }
      strokePath(ctx, pts, 8 * zoom);
      ctx.restore();
      if (motion && q === 'full') {
        animating = true;
        const length = pathLength(pts);
        const radius = Math.max(2.5, 3.6 * zoom);
        for (let k = 0; k < 2; k++) {
          const d = (((now / 5 + (k * length) / 2) % length) + length) % length;
          const p = pointAlong(pts, d);
          const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, radius * 2.2);
          g.addColorStop(0, c.particle);
          g.addColorStop(0.35, col);
          g.addColorStop(1, withAlpha(col, 0));
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(p.x, p.y, radius * 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // 3. Chips: heat bars, cooling trails, errors, counters and LEDs.
    const showText = q === 'full' && zoom * 10 >= 6;
    const nodes = new Set<NodeId>([...counts.keys(), ...errors.keys(), ...this.lastSeen.keys()]);
    for (const id of nodes) {
      const bb = this.box(id, false);
      if (!bb) continue;
      const count = counts.get(id) ?? 0;
      const errorCount = errors.get(id) ?? 0;
      const micros = this.byTime ? (metric.get(id) ?? 0) : 0;
      const level = heatLevel(this.byTime ? micros : count, maxMetric);
      const seen = this.lastSeen.get(id);
      const isActive = this.active.has(id);
      const fade = seen === undefined || isActive ? undefined : (now - seen) / FADE_MS;
      if (fade !== undefined && fade >= 1 && !this.onStack.has(id)) this.lastSeen.delete(id);
      const w = bb.x2 - bb.x1;
      const h = bb.y2 - bb.y1;
      const cut = 5 * zoom;

      if (this.heatOn && level > 0) {
        const hc = onScale(c.heat, level);
        ctx.save();
        ctx.fillStyle = withAlpha(hc, 0.05 + 0.1 * level);
        cutRect(ctx, bb.x1, bb.y1, w, h, cut);
        ctx.fill();
        ctx.fillStyle = hc;
        if (q === 'full') {
          ctx.shadowColor = hc;
          ctx.shadowBlur = 2 + 6 * level;
        }
        const barH = Math.max(1, 1.6 * zoom);
        const barW = (w - 34 * zoom) * (0.15 + 0.85 * level);
        ctx.fillRect(bb.x1 + 22 * zoom, bb.y2 - barH - 1.5 * zoom, barW, barH);
        ctx.restore();
      }
      if (fade !== undefined && fade < 1) {
        animating = true;
        ctx.save();
        ctx.strokeStyle = onScale(c.fade, fade);
        ctx.globalAlpha = 1 - fade;
        ctx.lineWidth = Math.max(1, 1.3 * zoom);
        if (q === 'full') {
          ctx.shadowColor = colour(this.lastColour.get(id));
          ctx.shadowBlur = 8 * (1 - fade);
        }
        cutRect(ctx, bb.x1, bb.y1, w, h, cut);
        ctx.stroke();
        ctx.restore();
      }
      if (errorCount > 0) {
        ctx.save();
        ctx.strokeStyle = c.error;
        ctx.lineWidth = Math.max(1.2, 1.5 * zoom);
        if (q === 'full') {
          ctx.shadowColor = c.error;
          ctx.shadowBlur = 6;
        }
        cutRect(ctx, bb.x1, bb.y1, w, h, cut);
        ctx.stroke();
        ctx.restore();
      }
      if (showText && h > 14) {
        const midY = (bb.y1 + bb.y2) / 2;
        const ledX = bb.x2 - 9 * zoom;
        let led: string | undefined;
        if (errorCount > 0) led = c.error;
        else if (isActive) led = colour(this.active.get(id));
        else if (this.onStack.has(id)) led = colour(this.onStack.get(id));
        else if (fade !== undefined && fade < 1) led = onScale(c.fade, fade);
        else if (count > 0) led = withAlpha(c.path, 0.45);
        // Counter: calls (or own time), or "!n" in red for exceptions.
        const label =
          errorCount > 0
            ? `!${formatCount(errorCount)}`
            : this.byTime && micros > 0
              ? formatSeconds(micros / 1e6)
              : count > 0
                ? formatCount(count)
                : '';
        if (label) {
          ctx.font = `${errorCount > 0 ? '600 ' : ''}${(9.5 * zoom).toFixed(1)}px ${c.fontMono}`;
          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = errorCount > 0 ? c.error : c.dim;
          ctx.fillText(label, ledX - 8 * zoom, midY + 0.5);
        }
        if (led) {
          ctx.save();
          ctx.fillStyle = led;
          if (led === c.error || isActive) {
            ctx.shadowColor = led;
            ctx.shadowBlur = 6;
          }
          ctx.beginPath();
          ctx.arc(ledX, midY, Math.max(1.5, 2.6 * zoom), 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    }

    // 4. Callers on the stack: an outline in their thread's colour.
    for (const [id, index] of this.onStack) {
      const bb = this.box(id, false);
      if (!bb) continue;
      ctx.save();
      ctx.strokeStyle = colour(index);
      ctx.lineWidth = Math.max(1.2, 1.5 * zoom);
      cutRect(ctx, bb.x1, bb.y1, bb.x2 - bb.x1, bb.y2 - bb.y1, 5 * zoom);
      ctx.stroke();
      ctx.restore();
    }

    // 5. The running function(s): tint, bloom, outline, pulse ring.
    for (const [id, index] of this.active) {
      const bb = this.box(id, false);
      if (!bb) continue;
      const col = colour(index);
      const w = bb.x2 - bb.x1;
      const h = bb.y2 - bb.y1;
      ctx.save();
      if (q !== 'minimal') {
        const cx = (bb.x1 + bb.x2) / 2;
        const cy = (bb.y1 + bb.y2) / 2;
        const r = Math.max(w, h) * 0.75;
        const bloom = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
        bloom.addColorStop(0, withAlpha(col, 0.16));
        bloom.addColorStop(1, withAlpha(col, 0));
        ctx.fillStyle = bloom;
        ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
      }
      ctx.fillStyle = withAlpha(col, 0.18);
      cutRect(ctx, bb.x1, bb.y1, w, h, 5 * zoom);
      ctx.fill();
      ctx.strokeStyle = index === 0 ? c.running : col;
      ctx.lineWidth = Math.max(1.5, 1.8 * zoom);
      if (q === 'full') {
        ctx.shadowColor = col;
        ctx.shadowBlur = 10;
      }
      ctx.stroke();
      ctx.restore();
      if (motion) {
        animating = true;
        const phase = (now % PULSE_MS) / PULSE_MS;
        const grow = (2 + phase * 9) * zoom;
        ctx.save();
        ctx.globalAlpha = (1 - phase) * 0.7;
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(1, 1.3 * zoom);
        cutRect(
          ctx,
          bb.x1 - grow,
          bb.y1 - grow,
          w + 2 * grow,
          h + 2 * grow,
          (5 + phase * 4) * zoom,
        );
        ctx.stroke();
        ctx.restore();
      }
    }

    // 5b. Exception badges beside chips: "! ValueError". A stuck badge goes after it.
    const badgeEnd = new Map<NodeId, number>();
    if (q !== 'minimal' && zoom * 10 >= 5) {
      const s = clamp(zoom);
      ctx.save();
      ctx.font = `600 ${(9 * s).toFixed(1)}px ${c.fontMono}`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      for (const [id, info] of this.exceptions) {
        if (!this.errors.has(id)) continue;
        const bb = this.box(id, false);
        if (!bb) continue;
        const text = `! ${shorten(info.type, 22)}`;
        const w = ctx.measureText(text).width + 10 * s;
        const h = 13 * s;
        const gap = 3 * s;
        const right = bb.x2 + gap + 5;
        const x = right + w <= this.canvas.width / ratio ? right : bb.x1 - gap - 5 - w;
        const y = (bb.y1 + bb.y2) / 2 - h / 2;
        ctx.fillStyle = withAlpha(c.error, 0.16);
        cutRect(ctx, x, y, w, h, 3 * s);
        ctx.fill();
        ctx.strokeStyle = c.error;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = c.error;
        ctx.fillText(text, x + 5 * s, y + h / 2 + 0.5);
        if (x > bb.x2) badgeEnd.set(id, x + w);
      }
      // Comparing two runs: "▲ 3.1×", "+ new", "! fails now"… beside each changed function.
      for (const [id, mark] of this.marks) {
        const bb = this.box(id, false);
        if (!bb || mark.text === '') continue;
        const tone = mark.tone === 'dim' ? withAlpha(c.text, 0.6) : c[mark.tone];
        const w = ctx.measureText(mark.text).width + 10 * s;
        const h = 13 * s;
        const right = (badgeEnd.get(id) ?? bb.x2 + 3 * s) + 5;
        const x = right + w <= this.canvas.width / ratio ? right : bb.x1 - 3 * s - 5 - w;
        const y = (bb.y1 + bb.y2) / 2 - h / 2;
        ctx.fillStyle = c.bg;
        cutRect(ctx, x, y, w, h, 3 * s);
        ctx.fill();
        ctx.strokeStyle = tone;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = tone;
        ctx.fillText(mark.text, x + 5 * s, y + h / 2 + 0.5);
        if (x > bb.x2) badgeEnd.set(id, x + w);
      }
      ctx.restore();
    }

    // 6. Looks stuck: a dashed warning outline and how long it has been.
    for (const [id, { seconds, kind, line }] of this.stuck) {
      const bb = this.box(id, false) ?? this.box(id, true);
      if (!bb) continue;
      const gap = 3 * clamp(zoom);
      ctx.save();
      ctx.strokeStyle = c.warn;
      ctx.lineWidth = Math.max(1.2, 1.5 * zoom);
      ctx.setLineDash([4 * clamp(zoom), 3 * clamp(zoom)]);
      cutRect(
        ctx,
        bb.x1 - gap,
        bb.y1 - gap,
        bb.x2 - bb.x1 + 2 * gap,
        bb.y2 - bb.y1 + 2 * gap,
        6 * zoom,
      );
      ctx.stroke();
      ctx.setLineDash([]);
      if (zoom * 10 >= 5) {
        const at = line === undefined ? '' : ` L${line + 1}`;
        const text = `${kind === 'loop' ? 'looping?' : 'stuck?'}${at} ${Math.floor(seconds)}s`;
        ctx.font = `600 ${(9 * clamp(zoom)).toFixed(1)}px ${c.fontMono}`;
        const w = ctx.measureText(text).width + 10 * clamp(zoom);
        const h = 13 * clamp(zoom);
        // Beside the chip (right, or left when that is off-screen), not over its neighbours.
        const right = (badgeEnd.get(id) ?? bb.x2 + gap) + 5;
        const x = right + w <= this.canvas.width / ratio ? right : bb.x1 - gap - 5 - w;
        const y = (bb.y1 + bb.y2) / 2 - h / 2;
        ctx.fillStyle = c.bg;
        cutRect(ctx, x, y, w, h, 3 * clamp(zoom));
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = c.warn;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, x + w / 2, y + h / 2 + 0.5);
      }
      ctx.restore();
    }

    // 7. Reticle on the hovered node.
    if (this.hovered !== undefined) {
      const bb = this.box(this.hovered, false) ?? this.box(this.hovered, true);
      if (bb) {
        const gap = 5 * clamp(zoom);
        const s = 7 * clamp(zoom);
        brackets(
          ctx,
          bb.x1 - gap,
          bb.y1 - gap,
          bb.x2 - bb.x1 + 2 * gap,
          bb.y2 - bb.y1 + 2 * gap,
          s,
          c.text,
        );
      }
    }

    // 8. Click ripples.
    this.ripples = this.ripples.filter((r) => now - r.at < RIPPLE_MS);
    for (const r of this.ripples) {
      const t = (now - r.at) / RIPPLE_MS;
      ctx.save();
      ctx.globalAlpha = (1 - t) * 0.8;
      ctx.strokeStyle = c.path;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(r.x, r.y, 4 + t * 26, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      animating = true;
    }

    if (animating) this.schedule();
  };

  /** Counts summed onto the visible node standing in for each node. */
  private rollUp(map: ReadonlyMap<NodeId, number>): Map<NodeId, number> {
    const out = new Map<NodeId, number>();
    for (const [id, v] of map) {
      const rep = this.resolve(id);
      if (rep !== undefined) out.set(rep, (out.get(rep) ?? 0) + v);
    }
    return out;
  }

  private box(id: NodeId, modules: boolean): cytoscape.BoundingBox12 | undefined {
    const ele = this.cy.getElementById(id);
    if (ele.empty() || !ele.isNode() || !ele.visible()) return undefined;
    if (ele.isParent() !== modules) return undefined;
    return ele.renderedBoundingBox({ includeLabels: modules, includeOverlays: false });
  }

  /** The trace of an edge on screen: taxi bends, or the loop of a call within a module. */
  private edgePath(from: NodeId, to: NodeId): Point[] | undefined {
    const edge = this.cy.getElementById(edgeId(from, to));
    if (edge.empty() || !edge.isEdge() || !edge.visible()) return undefined;
    const start = edge.renderedSourceEndpoint();
    const end = edge.renderedTargetEndpoint();
    if (edge.hasClass('intra')) {
      // Same curve as the stylesheet: one control point beside the chips, to their right.
      const bulge = Math.abs(Number(edge.data('cpd')) || 0) * this.cy.zoom();
      const control = { x: Math.max(start.x, end.x) + bulge * 2, y: (start.y + end.y) / 2 };
      const pts: Point[] = [];
      for (let i = 0; i <= 12; i++) {
        const t = i / 12;
        const u = 1 - t;
        pts.push({
          x: u * u * start.x + 2 * u * t * control.x + t * t * end.x,
          y: u * u * start.y + 2 * u * t * control.y + t * t * end.y,
        });
      }
      return pts;
    }
    const bends = edge.renderedSegmentPoints() ?? [];
    return [start, ...bends, end];
  }
}

function clamp(zoom: number): number {
  return Math.min(1.5, Math.max(0.6, zoom));
}

function brackets(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  s: number,
  color: string,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(x, y + s);
  ctx.lineTo(x, y);
  ctx.lineTo(x + s, y);
  ctx.moveTo(x + w - s, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + s);
  ctx.moveTo(x + w, y + h - s);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w - s, y + h);
  ctx.moveTo(x + s, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + h - s);
  ctx.stroke();
  ctx.restore();
}

function strokePath(ctx: CanvasRenderingContext2D, pts: Point[], radius: number): void {
  const first = pts[0];
  if (!first) return;
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i] as Point;
    const n = pts[i + 1] as Point;
    ctx.arcTo(p.x, p.y, n.x, n.y, radius);
  }
  const last = pts[pts.length - 1] as Point;
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
}

function pathLength(pts: Point[]): number {
  let length = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as Point;
    const b = pts[i] as Point;
    length += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return Math.max(1, length);
}

function pointAlong(pts: Point[], distance: number): Point {
  let left = distance;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as Point;
    const b = pts[i] as Point;
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (left <= d && d > 0) {
      return { x: a.x + ((b.x - a.x) * left) / d, y: a.y + ((b.y - a.y) * left) / d };
    }
    left -= d;
  }
  return pts[pts.length - 1] ?? { x: 0, y: 0 };
}

/** `text` cut to `max` characters with an ellipsis. */
function shorten(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
