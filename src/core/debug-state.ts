// Debug Adapter Protocol bookkeeping: which threads are stopped and what their stacks are, per
// debug session. Fed the raw DAP messages a tracker sees; never imports `vscode`.
//
// VS Code pages stack traces (the top frame first, the rest later with `startFrame`), so each
// stackTrace response is matched to its request by `request_seq` to know the thread and offset.

export interface DapFrame {
  id: number;
  name: string;
  /** Absolute path, when the frame's source is a file. */
  path?: string;
  /** 0-based line. */
  line: number;
}

export interface StoppedThread {
  session: string;
  thread: number;
  /** From the adapter's `threads` response, when seen. */
  name?: string;
  /** The `stopped` event's reason, e.g. 'breakpoint', 'step', 'exception'. */
  reason?: string;
  /** Increases with every stop, so a consumer can act once per stop. */
  stop: number;
  /** For a stop on an exception: its type and message, once the adapter has said. */
  exception?: { type: string; message: string };
  frames: DapFrame[];
}

interface PendingStackTrace {
  thread: number;
  startFrame: number;
}

interface SessionState {
  name: string;
  /** Threads currently stopped, with the frames received so far (top first). */
  stopped: Map<number, DapFrame[]>;
  pending: Map<number, PendingStackTrace>;
  /** exceptionInfo requests in flight: request seq → thread. */
  pendingExceptions: Map<number, number>;
  linesStartAt1: boolean;
  /** The last stop paused every thread, so stacks of threads not seen yet are valid too. */
  allStopped: boolean;
  threadNames: Map<number, string>;
  /** Why and in which stop each stopped thread paused. */
  stops: Map<
    number,
    { reason: string | undefined; stop: number; exception?: { type: string; message: string } }
  >;
}

/** Requests after which the debuggee runs again: their threads' stacks are no longer valid. */
const RUN_REQUESTS = new Set([
  'continue',
  'next',
  'stepIn',
  'stepOut',
  'stepBack',
  'reverseContinue',
  'goto',
  'restartFrame',
]);

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

const MAX_MESSAGE = 300;

/**
 * Type and message from an exceptionInfo response body. Adapters differ: debugpy puts the type
 * in exceptionId and the message in description; js-debug puts the stack in description
 * ("TypeError: message\n    at …"); details.typeName / details.message are used when given.
 */
export function exceptionFromInfo(body: Record<string, unknown>): {
  type: string;
  message: string;
} {
  const details = isRecord(body['details']) ? body['details'] : {};
  const rawType = str(details['typeName']) ?? str(body['exceptionId']) ?? 'Exception';
  // "builtins.ValueError" → "ValueError"; "java.lang.IllegalStateException" → its last part.
  const type = rawType.slice(rawType.lastIndexOf('.') + 1) || rawType;
  let message =
    (str(body['description']) ?? str(details['message']) ?? '').split(/\r?\n/, 1)[0] ?? '';
  for (const prefix of [`${rawType}: `, `${type}: `, 'Uncaught ']) {
    if (message.startsWith(prefix)) message = message.slice(prefix.length);
  }
  if (message.startsWith(`${type}: `)) message = message.slice(type.length + 2);
  if (message === type || message === rawType) message = '';
  if (message.length > MAX_MESSAGE) message = `${message.slice(0, MAX_MESSAGE - 1)}…`;
  return { type, message };
}

export class DebugState {
  private readonly sessions = new Map<string, SessionState>();
  private version = 0;
  private stopCount = 0;

  /** Increments whenever the stopped threads or their frames change. */
  get changes(): number {
    return this.version;
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

  sessionName(session: string): string | undefined {
    return this.sessions.get(session)?.name;
  }

  startSession(session: string, name: string): void {
    this.sessions.set(session, {
      name,
      stopped: new Map(),
      pending: new Map(),
      pendingExceptions: new Map(),
      linesStartAt1: true,
      allStopped: false,
      threadNames: new Map(),
      stops: new Map(),
    });
    this.version++;
  }

  endSession(session: string): void {
    if (this.sessions.delete(session)) this.version++;
  }

  /** A message from VS Code to the debug adapter. */
  onRequest(session: string, message: unknown): void {
    const state = this.sessions.get(session);
    if (!state || !isRecord(message) || message['type'] !== 'request') return;
    const seq = num(message['seq']);
    const command = message['command'];
    const args = isRecord(message['arguments']) ? message['arguments'] : {};
    if (command === 'initialize') {
      state.linesStartAt1 = args['linesStartAt1'] !== false;
    } else if (command === 'stackTrace' && seq !== undefined) {
      const thread = num(args['threadId']);
      if (thread !== undefined) {
        state.pending.set(seq, { thread, startFrame: num(args['startFrame']) ?? 0 });
      }
    } else if (command === 'exceptionInfo' && seq !== undefined) {
      const thread = num(args['threadId']);
      if (thread !== undefined) state.pendingExceptions.set(seq, thread);
    } else if (typeof command === 'string' && RUN_REQUESTS.has(command)) {
      const thread = num(args['threadId']);
      // Unless asked to run a single thread, adapters resume all of them.
      if (args['singleThread'] === true && thread !== undefined) this.resume(state, thread);
      else this.resumeAll(state);
    }
  }

  /** A message from the debug adapter to VS Code (response or event). */
  onMessage(session: string, message: unknown): void {
    const state = this.sessions.get(session);
    if (!state || !isRecord(message)) return;
    if (message['type'] === 'response') this.onResponse(state, message);
    else if (message['type'] === 'event') this.onEvent(state, message);
  }

  /** Every stopped thread that has frames, in session start order. */
  stoppedThreads(): StoppedThread[] {
    const result: StoppedThread[] = [];
    for (const [session, state] of this.sessions) {
      for (const [thread, frames] of state.stopped) {
        if (frames.length === 0) continue;
        const entry: StoppedThread = { session, thread, stop: 0, frames };
        const name = state.threadNames.get(thread);
        if (name !== undefined) entry.name = name;
        const stop = state.stops.get(thread);
        if (stop) {
          entry.stop = stop.stop;
          if (stop.reason !== undefined) entry.reason = stop.reason;
          if (stop.exception) entry.exception = stop.exception;
        }
        result.push(entry);
      }
    }
    return result;
  }

  private onResponse(state: SessionState, message: Json): void {
    if (message['command'] === 'threads' && message['success'] === true) {
      const body = isRecord(message['body']) ? message['body'] : {};
      for (const t of Array.isArray(body['threads']) ? body['threads'] : []) {
        const id = isRecord(t) ? num(t['id']) : undefined;
        if (id !== undefined && isRecord(t) && typeof t['name'] === 'string') {
          state.threadNames.set(id, t['name']);
        }
      }
      return;
    }
    if (message['command'] === 'exceptionInfo') {
      const seq = num(message['request_seq']);
      const thread = seq === undefined ? undefined : state.pendingExceptions.get(seq);
      if (seq !== undefined) state.pendingExceptions.delete(seq);
      const stop = thread === undefined ? undefined : state.stops.get(thread);
      if (!stop || !state.stopped.has(thread as number) || message['success'] !== true) return;
      stop.exception = exceptionFromInfo(isRecord(message['body']) ? message['body'] : {});
      this.version++;
      return;
    }
    if (message['command'] !== 'stackTrace') return;
    const seq = num(message['request_seq']);
    const pending = seq === undefined ? undefined : state.pending.get(seq);
    if (seq !== undefined) state.pending.delete(seq);
    if (!pending || message['success'] !== true) return;
    // Ignore stacks of threads that resumed while the request was in flight.
    const existing = state.stopped.get(pending.thread) ?? (state.allStopped ? [] : undefined);
    if (!existing) return;
    const body = isRecord(message['body']) ? message['body'] : {};
    const raw = Array.isArray(body['stackFrames']) ? body['stackFrames'] : [];
    const offset = state.linesStartAt1 ? 1 : 0;
    const frames: DapFrame[] = [];
    for (const f of raw) {
      if (!isRecord(f)) continue;
      const id = num(f['id']);
      const line = num(f['line']);
      if (id === undefined || line === undefined) continue;
      const source = isRecord(f['source']) ? f['source'] : undefined;
      const path = typeof source?.['path'] === 'string' ? source['path'] : undefined;
      const frame: DapFrame = {
        id,
        name: typeof f['name'] === 'string' ? f['name'] : '',
        line: Math.max(0, line - offset),
      };
      if (path !== undefined) frame.path = path;
      frames.push(frame);
    }
    const merged = existing.slice(0, pending.startFrame);
    merged.push(...frames);
    state.stopped.set(pending.thread, merged);
    this.version++;
  }

  private onEvent(state: SessionState, message: Json): void {
    const body = isRecord(message['body']) ? message['body'] : {};
    const thread = num(body['threadId']);
    switch (message['event']) {
      case 'stopped': {
        // Frames arrive in the stackTrace responses that follow.
        const reason = typeof body['reason'] === 'string' ? body['reason'] : undefined;
        const stop = ++this.stopCount;
        if (thread !== undefined) {
          state.stopped.set(thread, []);
          state.stops.set(thread, { reason, stop });
        }
        if (body['allThreadsStopped'] === true) {
          state.allStopped = true;
          for (const key of state.stopped.keys()) {
            state.stopped.set(key, []);
            // Other threads were paused along with it, not for its reason.
            if (key !== thread) state.stops.set(key, { reason: 'pause', stop });
          }
        }
        this.version++;
        break;
      }
      case 'continued':
        if (body['allThreadsContinued'] === false && thread !== undefined) {
          this.resume(state, thread);
        } else {
          this.resumeAll(state);
        }
        break;
      case 'thread':
        if (body['reason'] === 'exited' && thread !== undefined) this.resume(state, thread);
        break;
      case 'terminated':
      case 'exited':
        this.resumeAll(state);
        break;
    }
  }

  private resume(state: SessionState, thread: number): void {
    state.allStopped = false;
    if (state.stopped.delete(thread)) this.version++;
  }

  private resumeAll(state: SessionState): void {
    state.allStopped = false;
    if (state.stopped.size === 0) return;
    state.stopped.clear();
    this.version++;
  }
}
