// The one sentence under the map: what is running, what went wrong, or what the pointer is on.
// It replaces the toolbar's readouts, the legend and the tooltip. Pure.

import { formatSeconds } from './activity-view';
import type { RunMode } from './protocol';

export interface Place {
  name: string;
  /** Workspace-relative POSIX path. */
  file: string;
  /** 0-based. */
  line?: number;
}

export interface SentenceInput {
  mode: RunMode;
  /** A paused replay. */
  paused: boolean;
  /** Call counts are estimates (sampled runs). */
  estimated?: boolean;
  files: number;
  functions: number;
  /** The function the train is at. */
  step?: (Place & { calls: number }) | undefined;
  /** What the pointer is on, or what was clicked. */
  focus?:
    | {
        kind: 'file' | 'function';
        name: string;
        file: string;
        calls: number;
        errors: number;
        /** File: how many functions it has. */
        functions: number;
        /** Seconds in the function itself, when timed. */
        own?: number;
        exception?: { type: string; message: string };
      }
    | undefined;
  /** Code that looks stuck or keeps looping. */
  stuck?: (Place & { kind: 'stuck' | 'loop'; seconds: number }) | undefined;
  failure?: (Place & { type: string; message: string }) | undefined;
}

export interface Sentence {
  /** Shown in bold, before the rest. */
  lead: string;
  rest: string;
  tone: 'plain' | 'error' | 'warn';
}

export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const plural = (n: number, one: string): string =>
  `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;

const called = (n: number, estimated = false): string =>
  estimated
    ? `called about ${n.toLocaleString('en-US')} ${n === 1 ? 'time' : 'times'}`
    : n === 1
      ? 'called once'
      : n === 2
        ? 'called twice'
        : `called ${n.toLocaleString('en-US')} times`;

const where = (p: Place): string =>
  p.line === undefined ? `in ${p.file}` : `at line ${p.line + 1} of ${p.file}`;

export function sentence(s: SentenceInput): Sentence {
  if (s.focus) return focusSentence(s.focus, s.estimated);
  if (s.stuck) {
    const { name, seconds, kind } = s.stuck;
    const time = `${Math.floor(seconds)} seconds`;
    return {
      lead: name,
      rest:
        kind === 'loop'
          ? `has been looping for ${time}, ${where(s.stuck)}`
          : `has been busy or waiting for ${time}, ${where(s.stuck)}`,
      tone: 'warn',
    };
  }
  if (s.step) {
    const { name, file, calls } = s.step;
    const stopped = s.mode === 'debug' || (s.mode === 'replay' && s.paused);
    const verb = stopped ? 'is paused' : 'is running';
    const place = stopped ? where(s.step) : `in ${file}`;
    return {
      lead: name,
      rest: `${verb} ${place}${calls > 1 ? `, ${called(calls, s.estimated)}` : ''}`,
      tone: 'plain',
    };
  }
  if (s.failure) {
    const { type, name, file, line, message } = s.failure;
    const at = line === undefined ? file : `line ${line + 1} of ${file}`;
    return { lead: type, rest: `in ${name}, ${at}${message ? `: ${message}` : ''}`, tone: 'error' };
  }
  if (s.mode === 'live' || s.mode === 'demo') {
    return { lead: 'Running', rest: 'code that is not on the map', tone: 'plain' };
  }
  if (s.mode === 'debug') return { lead: 'Debugging', rest: 'until the next pause', tone: 'plain' };
  return {
    lead: plural(s.functions, 'function'),
    rest: `in ${plural(s.files, 'file')}. Run or debug a file to see it move.`,
    tone: 'plain',
  };
}

function focusSentence(
  f: NonNullable<SentenceInput['focus']>,
  estimated: boolean | undefined,
): Sentence {
  const parts: string[] = [];
  if (f.kind === 'file') parts.push(plural(f.functions, 'function'));
  if (f.calls > 0) parts.push(called(f.calls, estimated));
  if (f.own !== undefined && f.own > 0) parts.push(`${formatSeconds(f.own)} of its own time`);
  if (f.exception) {
    const { type, message } = f.exception;
    parts.push(message ? `raised ${type}: ${message}` : `raised ${type}`);
  } else if (f.errors > 0) {
    parts.push(plural(f.errors, 'exception'));
  }
  const place = f.kind === 'file' ? f.file.slice(0, Math.max(0, f.file.lastIndexOf('/'))) : f.file;
  return {
    lead: f.kind === 'file' ? baseName(f.file) : f.name,
    rest: [place && `in ${place}`, ...parts].filter((p) => p !== '').join(', '),
    tone: f.errors > 0 || f.exception ? 'error' : 'plain',
  };
}
