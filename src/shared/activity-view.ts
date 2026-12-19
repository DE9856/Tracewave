// Pure helpers for how activity is shown: heat levels and thread colours. Used by the webview.

import type { CompareChange } from './protocol';

/** Number of thread colours; thread 0's colour is the accent used for single-threaded runs. */
export const THREAD_COLOURS = 5;

/**
 * Heat of a node on a 0..1 scale, logarithmic so a function called 10,000 times doesn't wash
 * out one called 50 times. 0 for nodes that never ran.
 */
export function heatLevel(count: number, max: number): number {
  if (count <= 0 || max <= 0) return 0;
  return Math.min(1, Math.log1p(count) / Math.log1p(max));
}

/** Gives each thread a stable colour index in order of first appearance. */
export class ThreadColours {
  private readonly indexes = new Map<number, number>();

  of(thread: number): number {
    let index = this.indexes.get(thread);
    if (index === undefined) {
      index = this.indexes.size % THREAD_COLOURS;
      this.indexes.set(thread, index);
    }
    return index;
  }

  clear(): void {
    this.indexes.clear();
  }
}

/** A duration for chips and lists: "0.4ms", "12ms", "1.2s", "12s", "2m05s". */
export function formatSeconds(seconds: number): string {
  if (!(seconds > 0)) return '0ms';
  const ms = seconds * 1000;
  if (ms < 1) return `${ms.toFixed(1)}ms`;
  if (ms < 999.5) return `${Math.round(ms)}ms`;
  if (seconds < 9.95) return `${seconds.toFixed(1)}s`;
  if (seconds < 59.5) return `${Math.round(seconds)}s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}m${String(whole % 60).padStart(2, '0')}s`;
}

/** How a compared function is marked on the map: a short label and its colour role. */
export interface ChangeMark {
  text: string;
  tone: 'error' | 'warn' | 'path' | 'dim';
}

/** "▲ 3.1×" slower, "▼ 2.0×" faster, "+ new", "− gone", "! fails", "✓ fixed". */
export function changeMark(change: CompareChange, byTime: boolean): ChangeMark {
  const [a, b] = byTime ? change.own : change.calls;
  const ratio = (x: number, y: number): string => {
    const r = y > 0 ? x / y : 0;
    return r >= 10 ? `${Math.round(r)}×` : `${r.toFixed(1)}×`;
  };
  switch (change.kind) {
    case 'failed':
      return { text: '! fails now', tone: 'error' };
    case 'new':
      return { text: '+ new', tone: 'path' };
    case 'gone':
      return { text: '− not run', tone: 'dim' };
    case 'slower':
      return { text: `▲ ${ratio(b, a)}`, tone: 'warn' };
    case 'faster':
      return { text: `▼ ${ratio(a, b)}`, tone: 'path' };
    case 'fixed':
      return { text: '✓ no error', tone: 'path' };
    case 'renamed':
      return { text: '↷ renamed', tone: 'dim' };
    default:
      return { text: '', tone: 'dim' };
  }
}
