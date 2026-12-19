import * as vscode from 'vscode';
import { DebugState, type StoppedThread } from '../core/debug-state';
import type { NodeId } from '../shared/model';
import type { ExceptionInfo, ThreadStack } from '../shared/protocol';
import { log } from './log';
import type { MapHost } from './map-host';

/** Resolves a position to a map node (the static mapper's resolver). */
export type NodeAt = (uri: vscode.Uri, line: number) => NodeId | undefined;

const UPDATE_MS = 33; // at most ~30 updates a second, like the other activity sources

/**
 * Debug mode: watches every debug session's DAP traffic (any language) and shows the stopped
 * threads' stacks on the map. The thread and frame chosen in the Call Stack view come first.
 */
export class DebugTracker implements vscode.Disposable {
  private readonly state = new DebugState();
  private readonly threadIds = new Map<string, number>();
  /** Exception stops already reported (each is counted once). */
  private readonly reportedStops = new Set<number>();
  /** Stops whose exception type and message were sent (they may arrive after the stack). */
  private readonly reportedExceptions = new Set<number>();
  private readonly disposables: vscode.Disposable[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private seen = -1;
  private lastTop: NodeId | undefined;
  private lastStacks: ThreadStack[] = [];

  constructor(
    private readonly host: MapHost,
    private readonly nodeAt: () => NodeAt | undefined,
  ) {
    this.disposables.push(
      vscode.debug.registerDebugAdapterTrackerFactory('*', {
        createDebugAdapterTracker: (session) => this.track(session),
      }),
      vscode.debug.onDidChangeActiveStackItem(() => this.schedule(true)),
    );
  }

  /** The stacks most recently sent to the map (node ids, top first). For tests. */
  get stacks(): ThreadStack[] {
    return this.lastStacks;
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const d of this.disposables.splice(0)) d.dispose();
  }

  private track(session: vscode.DebugSession): vscode.DebugAdapterTracker {
    this.state.startSession(session.id, session.name);
    log.debug(`debug session started: ${session.name} (${session.type})`);
    this.schedule();
    const end = (): void => {
      this.state.endSession(session.id);
      this.schedule();
    };
    return {
      onWillReceiveMessage: (message: unknown) => {
        this.state.onRequest(session.id, message);
        this.schedule();
      },
      onDidSendMessage: (message: unknown) => {
        this.state.onMessage(session.id, message);
        this.schedule();
      },
      onWillStopSession: end,
      onExit: end,
      onError: (error) => log.debug(`debug adapter error in ${session.name}: ${error.message}`),
    };
  }

  /** Coalesces bursts of DAP messages into one map update. */
  private schedule(force = false): void {
    if (!force && this.state.changes === this.seen) return;
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.update();
    }, UPDATE_MS);
  }

  private update(): void {
    this.seen = this.state.changes;
    if (this.state.sessionCount === 0) {
      this.lastStacks = [];
      this.lastTop = undefined;
      this.threadIds.clear();
      this.reportedStops.clear();
      this.reportedExceptions.clear();
      this.host.setRunState('idle');
      return;
    }
    const nodeAt = this.nodeAt();
    const threads = this.ordered(this.state.stoppedThreads());
    const stacks: ThreadStack[] = [];
    const runtimeEdges: [NodeId, NodeId][] = [];
    const errors: { node: NodeId; count: number }[] = [];
    const exceptions: ExceptionInfo[] = [];
    for (const thread of threads) {
      const frames: NodeId[] = [];
      let topLine: number | undefined;
      for (const frame of thread.frames) {
        // Frames without a file (sourceReference only) or outside the map are not drawn.
        if (frame.path === undefined || !nodeAt) continue;
        const id = nodeAt(toUri(frame.path), frame.line);
        if (id === undefined || id === frames[frames.length - 1]) continue;
        if (frames.length === 0) topLine = frame.line;
        frames.push(id);
      }
      if (frames.length === 0) continue;
      // Paused on an exception: the function where it stopped shows as an error.
      if (thread.reason === 'exception' && !this.reportedStops.has(thread.stop)) {
        this.reportedStops.add(thread.stop);
        errors.push({ node: frames[0] as NodeId, count: 1 });
      }
      if (thread.exception && !this.reportedExceptions.has(thread.stop)) {
        this.reportedExceptions.add(thread.stop);
        exceptions.push({ node: frames[0] as NodeId, ...thread.exception });
      }
      for (let i = 0; i + 1 < frames.length; i++) {
        runtimeEdges.push([frames[i + 1] as NodeId, frames[i] as NodeId]);
      }
      const stack: ThreadStack = { thread: this.threadId(thread), frames };
      if (thread.name !== undefined) stack.name = thread.name;
      if (topLine !== undefined) stack.line = topLine;
      stacks.push(stack);
    }

    const paused = threads.length > 0;
    const first = threads[0];
    const name = first ? this.state.sessionName(first.session) : undefined;
    this.host.setRunState('debug', paused ? `Paused · ${name ?? 'debug'}` : 'Debugging');
    this.host.addRuntimeEdges(runtimeEdges);
    this.host.postActivity({
      t: Date.now() / 1000,
      stacks,
      touched: [],
      ...(errors.length > 0 ? { errors } : {}),
      ...(exceptions.length > 0 ? { exceptions } : {}),
    });
    this.lastStacks = stacks;

    const top = stacks[0]?.frames[0];
    if (top !== undefined && top !== this.lastTop && followActive()) this.host.follow(top);
    this.lastTop = top;
  }

  /**
   * The thread chosen in the Call Stack view first. When a frame is chosen, that thread's stack
   * starts at the frame, so the map highlights what the editor shows.
   */
  private ordered(threads: StoppedThread[]): StoppedThread[] {
    const item = vscode.debug.activeStackItem;
    if (!item) return threads;
    const index = threads.findIndex(
      (t) => t.session === item.session.id && t.thread === item.threadId,
    );
    if (index < 0) return threads;
    const chosen = threads[index] as StoppedThread;
    let frames = chosen.frames;
    if (item instanceof vscode.DebugStackFrame) {
      const at = frames.findIndex((f) => f.id === item.frameId);
      if (at > 0) frames = frames.slice(at);
    }
    return [{ ...chosen, frames }, ...threads.filter((_, i) => i !== index)];
  }

  /** Small, stable numbers for (session, thread) pairs, unique across sessions. */
  private threadId(thread: StoppedThread): number {
    const key = `${thread.session}\0${thread.thread}`;
    let id = this.threadIds.get(key);
    if (id === undefined) {
      id = this.threadIds.size + 1;
      this.threadIds.set(key, id);
    }
    return id;
  }
}

function followActive(): boolean {
  return vscode.workspace.getConfiguration('tracewave').get<boolean>('followActive', true);
}

/** DAP paths are file paths; a few adapters send URIs instead. */
function toUri(path: string): vscode.Uri {
  return /^[a-z][\w+.-]+:\/\//i.test(path) ? vscode.Uri.parse(path) : vscode.Uri.file(path);
}
