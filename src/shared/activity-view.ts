// Pure helpers for how activity is shown: heat levels and thread colours. Used by the webview.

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
