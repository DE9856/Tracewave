// Recordings of a run: a snapshot of the map plus every activity update, with times. Saved as
// `.tracewave.jsonl`: a header line, one line per frame, and an end line. Pure: no vscode.

import type { Graph, NodeId } from '../shared/model';
import {
  isExceptionInfo,
  isNodeTime,
  isMapEdge,
  isMapNode,
  isNodeCount,
  isThreadStack,
  type ActivityMessage,
  type ExceptionInfo,
  type NodeCount,
  type NodeTime,
  type ThreadStack,
} from '../shared/protocol';

export const RECORDING_VERSION = 1;
export const RECORDING_EXTENSION = '.tracewave.jsonl';
/** About 55 minutes at 30 updates a second; later updates are not recorded. */
export const MAX_FRAMES = 100_000;

export type RecordedMode = 'live' | 'debug' | 'demo';

export interface RecordingHeader {
  k: 'tracewave-recording';
  v: number;
  /** ISO time the run started. */
  created: string;
  mode: RecordedMode;
  label: string;
  graph: Graph;
  expanded: NodeId[];
}

export interface RecordedFrame {
  /** Seconds since the run started. */
  t: number;
  stacks: ThreadStack[];
  touched: NodeCount[];
  /** Nodes left by an exception (omitted when none). */
  errors?: NodeCount[];
  /** Type and message of those exceptions, when known (omitted when none). */
  exceptions?: ExceptionInfo[];
  /** Time spent in calls that finished (omitted when none). */
  time?: NodeTime[];
}

/** What a frame may carry besides stacks and entries. */
export type FrameExtras = Pick<ActivityMessage, 'errors' | 'exceptions' | 'time'>;

export interface Recording {
  header: RecordingHeader;
  frames: RecordedFrame[];
  /** Seconds from the start to the end of the run. */
  duration: number;
  /** Frames were dropped after MAX_FRAMES. */
  truncated: boolean;
}

export class RecordingError extends Error {}

/** Collects the frames of one run. Times are in milliseconds from any monotonic clock. */
export class RunRecorder {
  private readonly frames: RecordedFrame[] = [];
  private truncated = false;

  constructor(
    private readonly header: Omit<RecordingHeader, 'k' | 'v' | 'graph' | 'expanded'>,
    private readonly startMs: number,
    private readonly maxFrames = MAX_FRAMES,
  ) {}

  get frameCount(): number {
    return this.frames.length;
  }

  add(nowMs: number, stacks: ThreadStack[], touched: NodeCount[], extras: FrameExtras = {}): void {
    const { errors, exceptions, time } = extras;
    if (this.frames.length >= this.maxFrames) {
      this.truncated = true;
      return;
    }
    const frame: RecordedFrame = { t: seconds(nowMs - this.startMs), stacks, touched };
    if (errors && errors.length > 0) frame.errors = errors;
    if (exceptions && exceptions.length > 0) frame.exceptions = exceptions;
    if (time && time.length > 0) frame.time = time;
    this.frames.push(frame);
  }

  /** `graph` is the map at the end of the run (it includes calls first seen during the run). */
  finish(nowMs: number, graph: Graph, expanded: NodeId[]): Recording {
    const last = this.frames[this.frames.length - 1]?.t ?? 0;
    return {
      header: { k: 'tracewave-recording', v: RECORDING_VERSION, ...this.header, graph, expanded },
      frames: this.frames,
      duration: Math.max(last, seconds(nowMs - this.startMs)),
      truncated: this.truncated,
    };
  }
}

/** Seconds, rounded to the millisecond (keeps files small). */
function seconds(ms: number): number {
  return Math.max(0, Math.round(ms)) / 1000;
}

export function serializeRecording(recording: Recording): string {
  const lines = [JSON.stringify(recording.header)];
  for (const frame of recording.frames) lines.push(JSON.stringify(frame));
  lines.push(
    JSON.stringify({
      k: 'end',
      t: recording.duration,
      truncated: recording.truncated || undefined,
    }),
  );
  return `${lines.join('\n')}\n`;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const MODES: ReadonlySet<unknown> = new Set<RecordedMode>(['live', 'debug', 'demo']);

/** Parses a `.tracewave.jsonl` file. Throws RecordingError with a readable reason. */
export function parseRecording(text: string): Recording {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  const parse = (line: string, number: number): unknown => {
    try {
      return JSON.parse(line) as unknown;
    } catch {
      throw new RecordingError(`line ${number}: not valid JSON`);
    }
  };
  const first = lines[0] === undefined ? undefined : parse(lines[0], 1);
  if (!isRecord(first) || first['k'] !== 'tracewave-recording') {
    throw new RecordingError('not a Tracewave recording');
  }
  if (first['v'] !== RECORDING_VERSION) {
    throw new RecordingError(
      `recording version ${String(first['v'])} is not supported (expected ${RECORDING_VERSION})`,
    );
  }
  const graph = first['graph'];
  if (
    !isRecord(graph) ||
    !Array.isArray(graph['nodes']) ||
    !graph['nodes'].every(isMapNode) ||
    !Array.isArray(graph['edges']) ||
    !graph['edges'].every(isMapEdge)
  ) {
    throw new RecordingError('the map snapshot is malformed');
  }
  const expanded = first['expanded'];
  const header: RecordingHeader = {
    k: 'tracewave-recording',
    v: RECORDING_VERSION,
    created: typeof first['created'] === 'string' ? first['created'] : '',
    mode: MODES.has(first['mode']) ? (first['mode'] as RecordedMode) : 'live',
    label: typeof first['label'] === 'string' ? first['label'] : 'Recording',
    graph: { nodes: graph['nodes'], edges: graph['edges'] },
    expanded: Array.isArray(expanded)
      ? expanded.filter((id): id is string => typeof id === 'string')
      : [],
  };

  const frames: RecordedFrame[] = [];
  let duration: number | undefined;
  let truncated = false;
  let previous = 0;
  for (let i = 1; i < lines.length; i++) {
    const value = parse(lines[i] as string, i + 1);
    if (!isRecord(value)) throw new RecordingError(`line ${i + 1}: not an object`);
    if (value['k'] === 'end') {
      if (isTime(value['t'])) duration = value['t'];
      truncated = value['truncated'] === true;
      break;
    }
    const { t, stacks, touched, errors, exceptions, time } = value;
    if (
      (time !== undefined && (!Array.isArray(time) || !time.every(isNodeTime))) ||
      (errors !== undefined && (!Array.isArray(errors) || !errors.every(isNodeCount))) ||
      (exceptions !== undefined &&
        (!Array.isArray(exceptions) || !exceptions.every(isExceptionInfo))) ||
      !isTime(t) ||
      !Array.isArray(stacks) ||
      !stacks.every(isThreadStack) ||
      !Array.isArray(touched) ||
      !touched.every(isNodeCount)
    ) {
      throw new RecordingError(`line ${i + 1}: malformed frame`);
    }
    if (t < previous) throw new RecordingError(`line ${i + 1}: time goes backwards`);
    previous = t;
    const frame: RecordedFrame = { t, stacks, touched };
    if (Array.isArray(errors) && errors.length > 0) frame.errors = errors as NodeCount[];
    if (Array.isArray(exceptions) && exceptions.length > 0) {
      frame.exceptions = exceptions as ExceptionInfo[];
    }
    if (Array.isArray(time) && time.length > 0) frame.time = time as NodeTime[];
    frames.push(frame);
  }
  return { header, frames, duration: Math.max(duration ?? 0, previous), truncated };
}
