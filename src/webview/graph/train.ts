import type cytoscape from 'cytoscape';
import type { ChangeMark } from '../../shared/activity-view';
import { lineBlocks, placeLabels, type Box, type Labelled } from '../../shared/metro/labels';
import {
  ease,
  litAt,
  pace,
  pickNext,
  planRide,
  ridePaced,
  routeOf,
  type Ride,
} from '../../shared/metro/ride';
import {
  piecePoints,
  slice,
  type Piece,
  type Point,
  type Scene,
  type Station,
} from '../../shared/metro/scene';
import type { NodeId } from '../../shared/model';
import type { ActivityMessage } from '../../shared/protocol';
import { dot, drawHub, drawName, drawPlate, Layer, strokeTrack, TRACK } from './layer';
import { FONT, lineColour, type ThemeColors } from './theme';

/** How long a line stays lit after a call, in programs too fast to ride along with. */
const AFTERGLOW = 1200;
const PULSE = 420;
/** Time at a station before the next ride. */
const DWELL = { slow: 380, fast: 90 } as const;
const FAST_RIDE = 420;
const TRAIN = 17;
/** At the end of a run, at most this many stacks are still ridden to. */
const LAST = 6;

/** One call stack, as the map shows it. */
interface Stack {
  /** The same for stacks with the same route, whatever line is running. */
  key: string;
  /** When the program got here. */
  at: number;
  /** Stations, outermost first. */
  stops: NodeId[];
  /** The running function, which may have no station of its own. */
  top: NodeId | undefined;
  /** 0-based line running in `top`. */
  line: number | undefined;
  /** The function shown under each file station. */
  inside: ReadonlyMap<NodeId, NodeId>;
}

export interface Step {
  node: NodeId;
  line?: number;
}

/** What the train layer needs to know about the run. */
export interface TrainSource {
  colors(): ThemeColors;
  /** The station standing in for a node. */
  station(id: NodeId): NodeId | undefined;
  nameOf(id: NodeId): string;
  /** Stations where something ran, in the order they first did. */
  ran(): ReadonlySet<NodeId>;
  /** The exception that left a station, as a short label. */
  failure(id: NodeId): string | undefined;
}

const EMPTY: Stack = {
  key: '',
  at: 0,
  stops: [],
  top: undefined,
  line: undefined,
  inside: new Map(),
};

/**
 * Everything that moves, on its own canvas above Cytoscape: the lit call path, the train riding
 * it from call to call, and the names of what ran. Cost depends on activity, not on map size.
 */
export class TrainLayer {
  private readonly layer: Layer;
  private scene: Scene | undefined;
  private shown: Stack = EMPTY;
  private ride: { plan: Ride; to: Stack; from: number; time: number } | undefined;
  private waiting: Stack[] = [];
  private latest = '';
  private restUntil = 0;
  private busyUntil = 0;
  private pulseAt = -Infinity;
  private wake: ReturnType<typeof setTimeout> | undefined;
  /** The other threads' routes. */
  private others: Stack[] = [];
  private readonly seen = new Map<NodeId, number>();
  private stuck: ReadonlySet<NodeId> = new Set();
  private marks: ReadonlyMap<NodeId, ChangeMark> = new Map();
  private pointed: NodeId | undefined;
  private draws = 0;
  private readonly still = window.matchMedia('(prefers-reduced-motion: reduce)');

  constructor(
    private readonly cy: cytoscape.Core,
    container: HTMLElement,
    private readonly source: TrainSource,
    /** The train sets off for another function (undefined: it left the map). */
    private readonly onStep: (step: Step | undefined) => void,
  ) {
    this.layer = new Layer(cy, container, 'above', () => this.draw());
  }

  setScene(scene: Scene): void {
    this.scene = scene;
    // The old routes mean nothing here: wait for the next stack.
    this.ride = undefined;
    this.waiting = [];
    this.others = [];
    this.seen.clear();
    this.shown = EMPTY;
    this.latest = '';
    this.layer.redraw();
  }

  apply(activity: Pick<ActivityMessage, 'stacks' | 'touched'>): void {
    const now = performance.now();
    for (const { node } of activity.touched) {
      const id = this.source.station(node);
      if (id !== undefined) this.seen.set(id, now);
    }
    const [main, ...others] = activity.stacks;
    const stack = { ...(main ? this.read(main.frames, main.line) : EMPTY), at: now };
    if (stack.key !== this.latest) {
      this.latest = stack.key;
      this.waiting.push(stack);
      if (this.waiting.length > 200) this.waiting.splice(0, 100);
    } else {
      this.keepUp(stack);
      // The same function again: the train has nowhere to go, so it pulses.
      const again = stack.top !== undefined && activity.touched.some((t) => t.node === stack.top);
      if (again && now - this.pulseAt > PULSE) this.pulseAt = now;
    }
    this.others = others.map((s) => this.read(s.frames, s.line)).filter((s) => s.stops.length > 0);
    this.layer.redraw();
  }

  /** The run ended: the train makes its last calls and leaves. */
  finish(): void {
    this.others = [];
    this.waiting = this.waiting.slice(-LAST);
    if (this.latest !== '') this.waiting.push({ ...EMPTY, at: performance.now() });
    this.latest = '';
    this.layer.redraw();
  }

  /** Forgets stacks the train has not reached yet (a replay jumped). */
  skip(): void {
    this.waiting = [];
    this.seen.clear();
    this.latest = this.ride?.to.key ?? this.shown.key;
  }

  /** Where the train is going, or standing. */
  get at(): Step | undefined {
    return step(this.ride?.to ?? this.shown);
  }

  setStuck(stations: ReadonlySet<NodeId>): void {
    this.stuck = stations;
    this.layer.redraw();
  }

  setMarks(marks: ReadonlyMap<NodeId, ChangeMark>): void {
    this.marks = marks;
    this.layer.redraw();
  }

  /** The station under the pointer, or the clicked one. */
  point(id: NodeId | undefined): void {
    if (this.pointed === id) return;
    this.pointed = id;
    this.layer.redraw();
  }

  /** Whether this layer names a function, so the map at rest doesn't draw its name too. */
  names(id: NodeId): boolean {
    return this.marks.has(id) || this.source.ran().has(id);
  }

  redraw(): void {
    this.layer.redraw();
  }

  /** Frames drawn since the last call. */
  takeDrawCount(): number {
    const count = this.draws;
    this.draws = 0;
    return count;
  }

  dispose(): void {
    clearTimeout(this.wake);
    this.layer.dispose();
  }

  /** The same calls as last time, perhaps on another line: only the sentence changes. */
  private keepUp(stack: Stack): void {
    const { line } = stack;
    const last = this.waiting.at(-1);
    if (last) {
      last.line = line;
      return;
    }
    const at = this.ride?.to ?? this.shown;
    if (at.key !== stack.key) {
      // The train hopped to a busier stack before; the program has settled here since.
      if (stack.key !== '') this.waiting.push(stack);
      return;
    }
    if (at.line === line) return;
    const moved = { ...at, line };
    if (this.ride) this.ride.to = moved;
    else this.shown = moved;
    this.onStep(step(moved));
  }

  private read(frames: readonly NodeId[], line: number | undefined): Stack {
    if (frames.length === 0) return EMPTY;
    const stops: NodeId[] = [];
    const inside = new Map<NodeId, NodeId>();
    for (const frame of [...frames].reverse()) {
      const id = this.source.station(frame);
      if (id === undefined) continue;
      if (id !== stops[stops.length - 1]) stops.push(id);
      inside.set(id, frame);
    }
    const top = frames[0];
    return { key: [top ?? '', ...stops].join('\n'), at: 0, stops, top, line, inside };
  }

  /** Moves the train along; returns the lit route. */
  private advance(scene: Scene, now: number): Piece[] {
    if (this.ride) {
      const t = this.ride.time > 0 ? (now - this.ride.from) / this.ride.time : 1;
      if (t < 1) return litAt(this.ride.plan, ease(Math.max(0, t)));
      this.shown = this.ride.to;
      this.ride = undefined;
      const next = this.waiting[0];
      const rest = DWELL.slow * (next ? pace(now - next.at) : 1);
      this.restUntil = now + (now < this.busyUntil ? DWELL.fast : rest);
    }
    if (this.waiting.length > 0 && now >= this.restUntil) {
      const { next, rest, busy } = pickNext(this.waiting);
      this.waiting = rest;
      if (busy) this.busyUntil = now + AFTERGLOW;
      if (next) {
        const plan = planRide(scene, this.shown.stops, next.stops);
        const time = ridePaced(plan.length, now - next.at);
        this.ride = {
          plan,
          to: next,
          from: now,
          time: this.still.matches || plan.length < 1 ? 0 : busy ? Math.min(FAST_RIDE, time) : time,
        };
        this.onStep(step(next));
        return litAt(plan, 0);
      }
    }
    return routeOf(scene, this.shown.stops);
  }

  private draw(): boolean {
    this.draws++;
    const { scene } = this;
    if (!scene) return false;
    const { ctx } = this.layer;
    const c = this.source.colors();
    const now = performance.now();
    const zoom = this.cy.zoom();
    const lit = this.advance(scene, now);
    let moving = this.ride !== undefined;
    this.layer.map();

    // Lines with calls on them, in programs too fast to follow.
    if (now < this.busyUntil) {
      moving = true;
      for (const [id, at] of this.seen) {
        const left = 1 - (now - at) / AFTERGLOW;
        const s = scene.stations.get(id);
        const line = s && scene.lines[s.line];
        if (left <= 0 || !line) {
          this.seen.delete(id);
          continue;
        }
        ctx.globalAlpha = 0.75 * left;
        const points = scene.kind === 'files' ? line.points : slice(line.points, 0, s.at);
        strokeTrack(ctx, points, lineColour(c, line.colour).lit);
      }
      ctx.globalAlpha = 1;
    }
    for (const other of this.others) this.light(scene, routeOf(scene, other.stops), c);
    this.light(scene, lit, c);

    // Lit lines cover what stands on them: draw that again.
    for (const hub of scene.hubs) if (this.layer.sees(hub.point)) drawHub(ctx, hub, c);
    for (const plate of scene.plates) {
      if (this.layer.sees(plate.point, 300)) drawPlate(ctx, plate, c, zoom);
    }
    const ran = this.source.ran();
    const hubs = new Set(scene.hubs.map((h) => h.point.x));
    for (const s of scene.stations.values()) {
      if (!this.layer.sees(s.point)) continue;
      const failed = this.source.failure(s.id) !== undefined;
      if (failed) dot(ctx, s.point, 8, c.error);
      // White on white would vanish inside an interchange.
      const white = ran.has(s.id) && !(hubs.has(s.point.x) && isHub(scene, s));
      dot(ctx, s.point, white ? 5 : 4, white ? c.station : c.bg);
    }
    if (this.pointed !== undefined) {
      const s = scene.stations.get(this.pointed);
      if (s) ring(ctx, s.point, 10, c.text, 2.5);
    }

    for (const other of this.others) {
      const s = scene.stations.get(other.stops[other.stops.length - 1] ?? '');
      if (s)
        train(ctx, s.point, TRAIN * 0.65, lineColour(c, scene.lines[s.line]?.colour ?? 0).lit, c);
    }
    const head = lit[lit.length - 1];
    const standing = scene.stations.get(this.shown.stops[this.shown.stops.length - 1] ?? '');
    let at: Point | undefined;
    let colour = head?.colour;
    if (head) {
      const points = piecePoints(scene, head);
      at = points[points.length - 1];
    } else if (standing) {
      at = standing.point;
      colour = scene.lines[standing.line]?.colour;
    }
    if (at) {
      const beat = (now - this.pulseAt) / PULSE;
      const swell = beat < 1 && !this.still.matches ? Math.sin(Math.PI * beat) * 5 : 0;
      if (beat < 1) moving = true;
      train(ctx, at, TRAIN + swell, lineColour(c, colour ?? 0).lit, c);
    }

    for (const id of this.stuck) {
      const s = scene.stations.get(id);
      if (s) ring(ctx, s.point, TRAIN + 1.5, c.warn, 3, [7, 5]);
    }

    if (scene.kind === 'functions') this.nameFunctions(scene, c, zoom, ran);
    else this.nameFiles(scene, c, ran);

    clearTimeout(this.wake);
    if (!moving && this.waiting.length > 0) {
      // Standing at a station: nothing to draw until it leaves.
      this.wake = setTimeout(() => this.layer.redraw(), Math.max(0, this.restUntil - now));
    }
    return moving;
  }

  private light(scene: Scene, pieces: readonly Piece[], c: ThemeColors): void {
    for (const piece of pieces) {
      strokeTrack(this.layer.ctx, piecePoints(scene, piece), lineColour(c, piece.colour).lit);
    }
  }

  private nameFunctions(
    scene: Scene,
    c: ThemeColors,
    zoom: number,
    ran: ReadonlySet<NodeId>,
  ): void {
    const { ctx } = this.layer;
    const current = (this.ride?.to ?? this.shown).stops.at(-1);
    const named = new Set([...ran, ...this.marks.keys()]);
    for (const id of named) {
      const s = scene.stations.get(id);
      if (!s || !this.layer.sees(s.point, 200)) continue;
      const failure = this.source.failure(id);
      const mark = this.marks.get(id);
      const label = mark?.text ? { ...s, label: `${s.label} ${mark.text}` } : s;
      const colour = failure ? c.errorText : mark ? tone(mark, c) : c.text;
      drawName(ctx, label, zoom, colour, id === current || failure ? 700 : 400);
    }
  }

  /** Names of the files that ran, as many as fit: where the train is first. */
  private nameFiles(scene: Scene, c: ThemeColors, ran: ReadonlySet<NodeId>): void {
    const { ctx } = this.layer;
    const now = this.ride?.to ?? this.shown;
    const path = [...now.stops].reverse();
    const ids = new Set<NodeId>([
      ...(this.pointed === undefined ? [] : [this.pointed]),
      ...path,
      ...this.others.flatMap((o) => o.stops.slice(-1)),
      ...[...ran].filter((id) => this.source.failure(id) !== undefined),
      ...this.marks.keys(),
      ...[...ran].reverse(),
    ]);
    this.layer.screen();
    const labels: (Labelled & { text: string; sub: string; colour: string; bold: boolean })[] = [];
    for (const id of ids) {
      const s = scene.stations.get(id);
      if (!s || !this.layer.sees(s.point)) continue;
      const inside = path.includes(id) ? now.inside.get(id) : undefined;
      const mark = this.marks.get(id);
      const sub =
        this.source.failure(id) ?? mark?.text ?? (inside ? this.source.nameOf(inside) : '');
      const bold = path.includes(id);
      ctx.font = `${bold ? 700 : 400} 14px ${FONT}`;
      const width = Math.max(ctx.measureText(s.label).width, ctx.measureText(sub).width);
      labels.push({
        at: this.layer.toScreen(s.point),
        width,
        height: sub ? 34 : 17,
        side: s.side,
        text: s.label,
        sub,
        bold,
        colour: this.source.failure(id) ? c.errorText : mark ? tone(mark, c) : c.dim,
      });
    }
    const zoom = this.cy.zoom();
    const taken = scene.plates.map((p): Box => {
      const at = this.layer.toScreen(p.point);
      const w = (p.width / 2) * zoom;
      return { x1: at.x - w, x2: at.x + w, y1: at.y - 13 * zoom, y2: at.y + 13 * zoom };
    });
    for (const line of scene.lines) {
      for (const p of lineBlocks(line.points, TRACK)) {
        const at = this.layer.toScreen(p);
        const r = (TRACK / 2) * zoom;
        taken.push({ x1: at.x - r, x2: at.x + r, y1: at.y - r, y2: at.y + r });
      }
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const { label, box } of placeLabels(labels, taken, (TRAIN + 1) * zoom + 4)) {
      const x = (box.x1 + box.x2) / 2;
      ctx.font = `${label.bold ? 700 : 400} 14px ${FONT}`;
      ctx.fillStyle = label.bold || label.text === '' ? c.text : c.dim;
      ctx.fillText(label.text, x, box.y1 + 9);
      if (!label.sub) continue;
      ctx.font = `400 14px ${FONT}`;
      ctx.fillStyle = label.colour;
      ctx.fillText(label.sub, x, box.y1 + 26);
    }
  }
}

function step(stack: Stack): Step | undefined {
  if (stack.top === undefined) return undefined;
  return stack.line === undefined ? { node: stack.top } : { node: stack.top, line: stack.line };
}

const isHub = (scene: Scene, s: Station): boolean =>
  scene.hubs.some((h) => h.point.x === s.point.x && Math.abs(h.point.y - s.point.y) < h.height / 2);

function tone(mark: ChangeMark, c: ThemeColors): string {
  const tones = { error: c.errorText, warn: c.warn, path: c.good, dim: c.dim } as const;
  return tones[mark.tone];
}

function ring(
  ctx: CanvasRenderingContext2D,
  p: Point,
  radius: number,
  colour: string,
  width: number,
  dash: number[] = [],
): void {
  ctx.beginPath();
  ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
  ctx.setLineDash(dash);
  ctx.strokeStyle = colour;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.setLineDash([]);
}

function train(
  ctx: CanvasRenderingContext2D,
  p: Point,
  radius: number,
  colour: string,
  c: ThemeColors,
): void {
  // The ground-coloured rim keeps the train apart from interchanges of the same colour.
  dot(ctx, p, radius + 3, c.bg);
  dot(ctx, p, radius, c.station);
  dot(ctx, p, radius * 0.55, colour);
}
