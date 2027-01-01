// How a train moves between two call stacks: back to the last shared caller, then out to the
// new function. Pure.

import type { NodeId } from '../model';
import { leg, pieceLength, type Piece, type Scene } from './scene';

/** A call stack as stations, outermost first, without repeats next to each other. */
export type Stops = readonly NodeId[];

export interface Ride {
  from: Piece[];
  to: Piece[];
  /** Length of the old route, of the new one, and of what they share. */
  fromLength: number;
  toLength: number;
  shared: number;
  length: number;
}

/** The whole route of a stack: every call in it, outermost first. */
export function routeOf(scene: Scene, stops: Stops): Piece[] {
  const pieces: Piece[] = [];
  // A program starts at the left end of its first function's line.
  const first = scene.stations.get(stops[0] ?? '');
  const line = first && scene.lines[first.line];
  if (scene.kind === 'functions' && first && line && !line.parent) {
    pieces.push({ line: first.line, from: 0, to: first.at, colour: line.colour });
  }
  for (let i = 1; i < stops.length; i++) {
    pieces.push(...leg(scene, stops[i - 1] as NodeId, stops[i] as NodeId));
  }
  return pieces;
}

const total = (pieces: readonly Piece[]): number => pieces.reduce((t, p) => t + pieceLength(p), 0);

export function planRide(scene: Scene, from: Stops, to: Stops): Ride {
  let common = 0;
  while (common < from.length && common < to.length && from[common] === to[common]) common++;
  const a = routeOf(scene, from);
  // Stacks with different outermost callers: ride straight over, then light the new route.
  const b = routeOf(scene, to);
  const shared = common > 0 ? total(routeOf(scene, from.slice(0, common))) : 0;
  const fromLength = total(a);
  const toLength = total(b);
  return {
    from: a,
    to: b,
    fromLength,
    toLength,
    shared,
    length: fromLength - shared + (toLength - shared),
  };
}

/** The lit part of the map `progress` (0..1, already eased) into a ride. */
export function litAt(ride: Ride, progress: number): Piece[] {
  const travelled = progress * ride.length;
  const back = ride.fromLength - ride.shared;
  return travelled < back
    ? cut(ride.from, ride.fromLength - travelled)
    : cut(ride.to, ride.shared + travelled - back);
}

/** The first `length` of a route. */
function cut(pieces: readonly Piece[], length: number): Piece[] {
  const out: Piece[] = [];
  let left = length;
  for (const piece of pieces) {
    if (left <= 0) break;
    const size = pieceLength(piece);
    const used = Math.min(size, left);
    out.push({
      ...piece,
      to: piece.to >= piece.from ? piece.from + used : piece.from - used,
    });
    left -= size;
  }
  return out;
}

/** Milliseconds a ride takes: short hops stay visible, long ones don't drag. */
export function rideTime(length: number): number {
  return length < 1 ? 320 : Math.min(1100, Math.max(420, length * 1.7));
}

/** Later than this behind the program, the train goes at full speed. */
const LATE = 600;
const FASTEST = 0.3;
const SHORTEST_RIDE = 180;

/**
 * How much of its normal time the train takes when it is `late` milliseconds behind the program:
 * 1 when it keeps up, less the further it falls behind.
 */
export function pace(late: number): number {
  const behind = Math.min(1, Math.max(0, late) / LATE);
  return 1 - (1 - FASTEST) * behind;
}

/** Milliseconds a ride takes when it sets off `late`: quicker, but never too quick to see. */
export function ridePaced(length: number, late: number): number {
  const time = rideTime(length);
  return Math.min(time, Math.max(SHORTEST_RIDE, time * pace(late)));
}

export function ease(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** More stacks waiting than this and the program is too fast to ride along with. */
export const MAX_WAITING = 3;

export interface Waiting {
  /** Equal for stacks that look the same on the map; '' when nothing runs. */
  key: string;
}

/**
 * The stack to ride to next, out of those waiting (oldest first). Slow programs are followed call
 * by call; fast ones by hopping to the stack seen most often (the newest of those, on a tie).
 * Returns what still waits after it.
 */
export function pickNext<T extends Waiting>(
  waiting: readonly T[],
): { next: T | undefined; rest: T[]; busy: boolean } {
  if (waiting.length <= MAX_WAITING) {
    return { next: waiting[0], rest: waiting.slice(1), busy: false };
  }
  const seen = new Map<string, number>();
  let next: T | undefined;
  let most = 0;
  for (const item of waiting) seen.set(item.key, (seen.get(item.key) ?? 0) + 1);
  // Between calls nothing runs: no reason to leave the map while the program goes on.
  const calls = waiting.filter((item) => item.key !== '');
  for (const item of calls.length > 0 ? calls : waiting) {
    const count = seen.get(item.key) ?? 0;
    if (count >= most) {
      most = count;
      next = item;
    }
  }
  return { next, rest: [], busy: true };
}
