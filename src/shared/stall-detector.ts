// Spots threads that look stuck. Two hints, neither a verdict:
//
// - stuck?   the thread's stack hasn't changed and the thread called nothing (an endless loop
//            with no calls, a long sleep, waiting on input, a lock or the network)
// - looping? one function has stayed on the stack and the thread only calls functions it has
//            already called (an endless loop that calls helpers, or just a long loop: a server's
//            main loop or a big batch job look the same)
//
// Live mode reports calls per thread (`ThreadStack.entered`), so a busy thread never hides a
// stuck one. Without that (demo, older recordings), any call anywhere counts as progress.
// The tracer sends nothing while nothing changes, so the caller checks on its own timer.

import type { NodeId } from './model';
import type { ThreadStack } from './protocol';

export type StallKind = 'stuck' | 'loop';

export interface Stall {
  kind: StallKind;
  thread: number;
  /** stuck: the function at the top of the stack; loop: the function the loop is in. */
  node: NodeId;
  /** How long it has been like this. */
  ms: number;
  /** The 0-based line running in `node`, when known (the top frame's line, see ThreadStack). */
  line?: number;
}

interface ThreadState {
  signature: string;
  top: NodeId;
  /** The latest line of the top frame, when the source reports it. */
  line: number | undefined;
  /** Last time the stack changed or the thread made a call. */
  since: number;
  /** Bottom first. */
  frames: NodeId[];
  /** For each depth (bottom first): since when frames[0..depth] have been unchanged. */
  prefixSince: number[];
  /** Functions this thread has run, and when it last ran one for the first time. */
  seen: Set<NodeId>;
  lastNew: number;
}

export class StallDetector {
  private readonly threads = new Map<number, ThreadState>();

  /**
   * The latest stacks of all threads (frames top first); threads not listed have finished.
   * `anyCalls`: whether any thread made calls since the last update (used for threads without
   * per-thread counts).
   */
  update(stacks: readonly ThreadStack[], nowMs: number, anyCalls = false): void {
    const listed = new Set<number>();
    for (const stack of stacks) {
      const top = stack.frames[0];
      if (top === undefined) continue;
      listed.add(stack.thread);
      const frames = [...stack.frames].reverse();
      const signature = stack.frames.join('\n');
      const previous = this.threads.get(stack.thread);
      const state: ThreadState = previous ?? {
        signature,
        top,
        line: undefined,
        since: nowMs,
        frames: [],
        prefixSince: [],
        seen: new Set(),
        lastNew: nowMs,
      };

      // How much of the stack, from the bottom, is the same as before.
      let same = 0;
      while (same < frames.length && frames[same] === state.frames[same]) same++;
      state.prefixSince = [
        ...state.prefixSince.slice(0, same),
        ...frames.slice(same).map(() => nowMs),
      ];
      state.frames = frames;

      for (const node of frames) this.see(state, node, nowMs);
      for (const { node } of stack.entered ?? []) this.see(state, node, nowMs);

      const called =
        stack.entered === undefined ? anyCalls : stack.entered.some((e) => e.count > 0);
      if (state.signature !== signature || called) state.since = nowMs;
      state.signature = signature;
      state.top = top;
      state.line = stack.line;
      this.threads.set(stack.thread, state);
    }
    for (const thread of [...this.threads.keys()]) {
      if (!listed.has(thread)) this.threads.delete(thread);
    }
  }

  /** Restarts every clock, e.g. after a pause, so the pause doesn't count. */
  restart(nowMs: number): void {
    for (const state of this.threads.values()) {
      state.since = nowMs;
      state.lastNew = nowMs;
      state.prefixSince = state.prefixSince.map(() => nowMs);
    }
  }

  /**
   * Threads that look stuck (unchanged for `stuckMs`) or looping (in one function for `loopMs`,
   * calling nothing new), longest first. A threshold of 0 turns that check off.
   */
  stalls(nowMs: number, stuckMs: number, loopMs = 0): Stall[] {
    const result: Stall[] = [];
    for (const [thread, state] of this.threads) {
      const unchanged = nowMs - state.since;
      if (stuckMs > 0 && unchanged >= stuckMs) {
        result.push(withLine({ kind: 'stuck', thread, node: state.top, ms: unchanged }, state));
        continue;
      }
      if (loopMs <= 0 || nowMs - state.lastNew < loopMs) continue;
      // The deepest function that has stayed put for loopMs: the loop is in it.
      for (let depth = state.frames.length - 1; depth >= 0; depth--) {
        const ms = nowMs - (state.prefixSince[depth] ?? nowMs);
        const node = state.frames[depth];
        if (ms >= loopMs && node !== undefined) {
          const ms2 = Math.min(ms, nowMs - state.lastNew);
          result.push(withLine({ kind: 'loop', thread, node, ms: ms2 }, state));
          break;
        }
      }
    }
    return result.sort((a, b) => b.ms - a.ms);
  }

  clear(): void {
    this.threads.clear();
  }

  private see(state: ThreadState, node: NodeId, nowMs: number): void {
    if (state.seen.has(node)) return;
    state.seen.add(node);
    state.lastNew = nowMs;
  }
}

/** Adds the running line when the stall is in the top frame (the only frame with a line). */
function withLine(stall: Stall, state: ThreadState): Stall {
  if (state.line !== undefined && stall.node === state.top) stall.line = state.line;
  return stall;
}
