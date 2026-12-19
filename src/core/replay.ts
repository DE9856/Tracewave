// Plays a recording back: the same activity updates at the same times (scaled by the speed),
// plus seeking. Pure: the clock and timers are injected, so tests drive time by hand.

import type { NodeId } from '../shared/model';
import {
  REPLAY_SPEEDS,
  type ActivityMessage,
  type ExceptionInfo,
  type HeatResetMessage,
  type NodeCount,
  type ThreadStack,
} from '../shared/protocol';
import type { RecordedFrame } from './recording';
import type { Recording } from './recording';

/** How far back a seek re-plays entries, so recently run nodes show their fading trail. */
export const TRAIL_SECONDS = 1.5;
const TICK_MS = 33;

export interface ReplayOutput {
  /** Replace the run's totals so far: calls (heatmap), exceptions and time. */
  heat(totals: Omit<HeatResetMessage, 'type'>): void;
  /** What happened since the last update. */
  activity(update: Omit<ActivityMessage, 'type' | 't'>): void;
  /** Position or play state changed. */
  state(state: ReplayPosition): void;
}

export interface ReplayPosition {
  t: number;
  duration: number;
  playing: boolean;
  speed: number;
}

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export class ReplayPlayer {
  private position = 0;
  /** Index of the first frame after `position`. */
  private next = 0;
  private playing = false;
  private speed = 1;
  private timer: unknown;
  private lastTick = 0;
  private lastStateMs = 0;

  constructor(
    private readonly recording: Recording,
    private readonly output: ReplayOutput,
    private readonly clock: Clock,
  ) {}

  get state(): ReplayPosition {
    return {
      t: this.position,
      duration: this.recording.duration,
      playing: this.playing,
      speed: this.speed,
    };
  }

  get ended(): boolean {
    return this.position >= this.recording.duration;
  }

  /** Shows the start of the recording (counts empty, nothing running). */
  start(): void {
    this.seek(0);
  }

  play(): void {
    if (this.playing) return;
    if (this.ended) this.seek(0);
    this.playing = true;
    this.lastTick = this.clock.now();
    this.schedule();
    this.output.state(this.state);
  }

  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    this.output.state(this.state);
  }

  setSpeed(speed: number): void {
    this.speed = nearestSpeed(speed);
    this.output.state(this.state);
  }

  /** Jumps to `t` seconds: counts up to then, the stacks running then, and the recent trail. */
  seek(t: number): void {
    const frames = this.recording.frames;
    const target = Math.min(Math.max(0, t), this.recording.duration);
    const trailFrom = target - TRAIL_SECONDS;
    const counts = new Map<NodeId, number>();
    const trail = new Map<NodeId, number>();
    const totals = new Totals();
    let stacks: ThreadStack[] = [];
    let i = 0;
    for (; i < frames.length; i++) {
      const frame = frames[i];
      if (!frame || frame.t > target) break;
      const into = frame.t > trailFrom ? trail : counts;
      for (const { node, count } of frame.touched) into.set(node, (into.get(node) ?? 0) + count);
      totals.add(frame);
      for (const stack of frame.stacks) {
        for (const node of stack.frames) if (!counts.has(node)) counts.set(node, 0);
      }
      stacks = frame.stacks;
    }
    this.position = target;
    this.next = i;
    // Counts before the trail window, then the trail as entries: together, the counts up to t.
    this.output.heat({ counts: toCounts(counts), ...totals.parts() });
    this.output.activity({ stacks, touched: toCounts(trail) });
    this.lastTick = this.clock.now();
    this.output.state(this.state);
  }

  dispose(): void {
    this.playing = false;
    this.clock.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(): void {
    this.timer = this.clock.setTimeout(() => this.tick(), TICK_MS);
  }

  /** Advances by the time elapsed (times the speed) and emits what happened meanwhile. */
  private tick(): void {
    if (!this.playing) return;
    const now = this.clock.now();
    const target = Math.min(
      this.recording.duration,
      this.position + ((now - this.lastTick) / 1000) * this.speed,
    );
    this.lastTick = now;
    this.advanceTo(target);
    if (this.ended) {
      this.playing = false;
      this.timer = undefined;
      this.output.state(this.state);
      return;
    }
    // Position updates for the timeline a few times a second are enough.
    if (now - this.lastStateMs >= 200) {
      this.lastStateMs = now;
      this.output.state(this.state);
    }
    this.schedule();
  }

  private advanceTo(target: number): void {
    const frames = this.recording.frames;
    let stacks: ThreadStack[] | undefined;
    const touched = new Map<NodeId, number>();
    const totals = new Totals();
    while (this.next < frames.length) {
      const frame = frames[this.next];
      if (!frame || frame.t > target) break;
      stacks = frame.stacks;
      for (const { node, count } of frame.touched) {
        touched.set(node, (touched.get(node) ?? 0) + count);
      }
      totals.add(frame);
      this.next++;
    }
    this.position = target;
    if (stacks !== undefined) {
      this.output.activity({ stacks, touched: toCounts(touched), ...totals.parts() });
    }
  }
}

/** Exceptions and time of several frames added up (the newest exception per node wins). */
class Totals {
  private readonly errors = new Map<NodeId, number>();
  private readonly exceptions = new Map<NodeId, ExceptionInfo>();
  private readonly time = new Map<NodeId, { total: number; own: number }>();

  add(frame: RecordedFrame): void {
    for (const { node, count } of frame.errors ?? []) {
      this.errors.set(node, (this.errors.get(node) ?? 0) + count);
    }
    for (const info of frame.exceptions ?? []) this.exceptions.set(info.node, info);
    for (const { node, total, own } of frame.time ?? []) {
      const t = this.time.get(node) ?? { total: 0, own: 0 };
      t.total += total;
      t.own += own;
      this.time.set(node, t);
    }
  }

  /** Only the parts that have something, as message fields. */
  parts(): Pick<ActivityMessage, 'errors' | 'exceptions' | 'time'> {
    const parts: Pick<ActivityMessage, 'errors' | 'exceptions' | 'time'> = {};
    if (this.errors.size > 0) parts.errors = toCounts(this.errors);
    if (this.exceptions.size > 0) parts.exceptions = [...this.exceptions.values()];
    if (this.time.size > 0) {
      parts.time = [...this.time].map(([node, t]) => ({ node, total: t.total, own: t.own }));
    }
    return parts;
  }
}

function toCounts(map: Map<NodeId, number>): NodeCount[] {
  return [...map].map(([node, count]) => ({ node, count }));
}

export function nearestSpeed(speed: number): number {
  let best: number = REPLAY_SPEEDS[0];
  for (const s of REPLAY_SPEEDS) if (Math.abs(s - speed) < Math.abs(best - speed)) best = s;
  return best;
}
