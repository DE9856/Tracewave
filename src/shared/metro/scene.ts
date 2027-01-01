// The map drawn as a transit map. Both views (files of a project, functions of a file) use the
// same scene: lines that branch off each other like a tree, with stations along them. Every call
// rides along lines that are drawn, so nothing crosses by accident. Pure: no DOM.

import type { NodeId } from '../model';

export interface Point {
  x: number;
  y: number;
}

/** Where a station's label goes, relative to its dot. */
export type Side = 'up' | 'down';

export interface Line {
  points: Point[];
  /** Index into the palette. */
  colour: number;
  /** The line this one branches off, and how far along that line. Roots have none. */
  parent?: { line: number; at: number };
}

export interface Station {
  id: NodeId;
  line: number;
  /** Distance along the line. */
  at: number;
  point: Point;
  label: string;
  side: Side;
  /** How far the station's own mark reaches towards its label. */
  reach: number;
}

export interface Plate {
  text: string;
  point: Point;
  width: number;
  colour: number;
  /** The folder or file it names. */
  id: string;
}

/** From the edge of a station's mark to the middle of its name: room for the train. */
export const NAME_GAP = 15;

/** Width of an interchange, and the height of a round one. */
export const HUB = 26;

/** A white interchange: where lines meet. Taller than HUB makes it a pill. */
export interface Hub {
  /** Its middle. */
  point: Point;
  height: number;
}

export interface Scene {
  kind: 'files' | 'functions';
  lines: Line[];
  stations: Map<NodeId, Station>;
  plates: Plate[];
  hubs: Hub[];
  bounds: { x1: number; y1: number; x2: number; y2: number };
}

/** A stretch of one line, in travel direction: `from` > `to` rides it backwards. */
export interface Piece {
  /** -1: a shuttle between two networks that share no line. */
  line: number;
  from: number;
  to: number;
  colour: number;
  /** Only for shuttles, which are not drawn until they are ridden. */
  points?: Point[];
}

export type Measure = (text: string, kind: 'station' | 'plate') => number;

const distance = (a: Point, b: Point): number => Math.hypot(b.x - a.x, b.y - a.y);

export function lengthOf(points: readonly Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += distance(points[i - 1] as Point, points[i] as Point);
  }
  return total;
}

/** The point `at` along a polyline (clamped to its ends). */
export function pointAt(points: readonly Point[], at: number): Point {
  let left = Math.max(0, at);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Point;
    const b = points[i] as Point;
    const d = distance(a, b);
    if (left <= d && d > 0) {
      return { x: a.x + ((b.x - a.x) * left) / d, y: a.y + ((b.y - a.y) * left) / d };
    }
    left -= d;
  }
  return points[points.length - 1] ?? { x: 0, y: 0 };
}

/** The part of a polyline between two distances, in travel order. */
export function slice(points: readonly Point[], from: number, to: number): Point[] {
  const low = Math.min(from, to);
  const high = Math.max(from, to);
  const out = [pointAt(points, low)];
  let at = 0;
  for (let i = 1; i < points.length - 1; i++) {
    at += distance(points[i - 1] as Point, points[i] as Point);
    if (at > low && at < high) out.push(points[i] as Point);
  }
  out.push(pointAt(points, high));
  return from <= to ? out : out.reverse();
}

export const pieceLength = (p: Piece): number => Math.abs(p.to - p.from);

export function piecePoints(scene: Scene, piece: Piece): Point[] {
  const points = piece.points ?? scene.lines[piece.line]?.points ?? [];
  return slice(points, piece.from, piece.to);
}

/** The ride from one station to another: back to where their lines meet, then out again. */
export function leg(scene: Scene, from: NodeId, to: NodeId): Piece[] {
  const a = scene.stations.get(from);
  const b = scene.stations.get(to);
  if (!a || !b || from === to) return [];
  const up = climb(scene, a);
  const down = climb(scene, b);
  const meet = up.findIndex((u) => down.some((d) => d.line === u.line));
  if (meet < 0) {
    const points = shuttle(a.point, b.point);
    const colour = scene.lines[b.line]?.colour ?? 0;
    return [{ line: -1, from: 0, to: lengthOf(points), colour, points }];
  }
  const shared = up[meet] as Stop;
  const other = down.findIndex((d) => d.line === shared.line);
  const pieces: Piece[] = [];
  const add = (line: number, start: number, end: number): void => {
    if (Math.abs(end - start) < 0.01) return;
    pieces.push({ line, from: start, to: end, colour: scene.lines[line]?.colour ?? 0 });
  };
  for (const stop of up.slice(0, meet)) add(stop.line, stop.at, 0);
  add(shared.line, shared.at, (down[other] as Stop).at);
  for (const stop of down.slice(0, other).reverse()) add(stop.line, 0, stop.at);
  return pieces;
}

interface Stop {
  line: number;
  at: number;
}

/** A station's line, then the lines it branches off, each with the point to get on or off. */
function climb(scene: Scene, station: Station): Stop[] {
  const stops: Stop[] = [{ line: station.line, at: station.at }];
  const seen = new Set([station.line]);
  let parent = scene.lines[station.line]?.parent;
  while (parent && !seen.has(parent.line)) {
    seen.add(parent.line);
    stops.push({ line: parent.line, at: parent.at });
    parent = scene.lines[parent.line]?.parent;
  }
  return stops;
}

/** Horizontal, then 45°, then horizontal or vertical: the same angles as the drawn lines. */
function shuttle(a: Point, b: Point): Point[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.min(Math.abs(dx), Math.abs(dy));
  const corner = { x: a.x + Math.sign(dx) * d, y: a.y + Math.sign(dy) * d };
  return [a, corner, b];
}

/** Grows `bounds` to hold a box; start from `emptyBounds()`. */
export function grow(
  bounds: Scene['bounds'],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): void {
  bounds.x1 = Math.min(bounds.x1, x1);
  bounds.y1 = Math.min(bounds.y1, y1);
  bounds.x2 = Math.max(bounds.x2, x2);
  bounds.y2 = Math.max(bounds.y2, y2);
}

export const emptyBounds = (): Scene['bounds'] => ({
  x1: Infinity,
  y1: Infinity,
  x2: -Infinity,
  y2: -Infinity,
});
