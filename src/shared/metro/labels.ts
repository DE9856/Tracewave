// Which names fit next to their stations. Pure.

import type { Point, Side } from './scene';

export interface Labelled {
  at: Point;
  width: number;
  height: number;
  /** Tried first; the other side is the fallback. */
  side: Side;
}

export interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const ROOM = 5;

/**
 * Places labels above or below their points, most important first. One that fits on neither side
 * is left out. `gap` is the distance between a point and its label.
 */
export function placeLabels<T extends Labelled>(
  labels: readonly T[],
  taken: readonly Box[],
  gap: number,
): { label: T; box: Box }[] {
  const boxes = [...taken];
  const placed: { label: T; box: Box }[] = [];
  for (const label of labels) {
    const sides: Side[] = label.side === 'up' ? ['up', 'down'] : ['down', 'up'];
    for (const side of sides) {
      const y1 = side === 'up' ? label.at.y - gap - label.height : label.at.y + gap;
      const x1 = label.at.x - label.width / 2;
      const box = { x1, y1, x2: x1 + label.width, y2: y1 + label.height };
      const clash = boxes.some(
        (b) => b.x1 < box.x2 + ROOM && b.x2 > box.x1 - ROOM && b.y1 < box.y2 && b.y2 > box.y1,
      );
      if (clash) continue;
      boxes.push(box);
      placed.push({ label, box });
      break;
    }
  }
  return placed;
}

/** Points every `step` along the sloping and vertical parts of a line, which names must avoid. */
export function lineBlocks(points: readonly Point[], step: number): Point[] {
  const out: Point[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Point;
    const b = points[i] as Point;
    if (Math.abs(b.y - a.y) < 1) continue;
    const count = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step);
    for (let k = 0; k <= count; k++) {
      out.push({ x: a.x + ((b.x - a.x) * k) / count, y: a.y + ((b.y - a.y) * k) / count });
    }
  }
  return out;
}
