import * as vscode from 'vscode';
import {
  parseRecording,
  RECORDING_EXTENSION,
  RecordingError,
  serializeRecording,
  type Recording,
} from '../core/recording';
import { ReplayPlayer, type Clock } from '../core/replay';
import type { NodeId } from '../shared/model';
import type { ReplayControlMessage } from '../shared/protocol';
import { log } from './log';
import type { MapHost } from './map-host';

const realClock: Clock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Replays recordings on the map, and saves and opens `.tracewave.jsonl` files. */
export class ReplayController implements vscode.Disposable {
  private player: ReplayPlayer | undefined;
  /** Counts of the last real run, put back when the replay closes. */
  private heatBefore: ReadonlyMap<NodeId, number> | undefined;
  private endWaiters: (() => void)[] = [];

  constructor(private readonly host: MapHost) {
    host.setReplayHandler((message) => this.handle(message));
    host.onWillRun(() => this.close());
    host.onRecording(() => {
      void vscode.commands.executeCommand('setContext', 'tracewave.hasRecording', true);
    });
  }

  get active(): boolean {
    return this.player !== undefined;
  }

  /** Shows a recording on the map, paused at its start. */
  start(recording: Recording, label = recording.header.label.replace(/^[^·]*·\s*/, '')): void {
    if (this.host.runMode !== 'idle' && this.host.runMode !== 'replay') {
      void vscode.window.showInformationMessage(
        'Tracewave: stop the current run before replaying.',
      );
      return;
    }
    this.player?.dispose();
    this.heatBefore ??= new Map(this.host.heatCounts);
    this.host.show();
    this.host.showReplay(recording.header.graph, recording.header.expanded);
    this.host.setRunState('replay', `Replay · ${label}`);
    const player = new ReplayPlayer(
      recording,
      {
        heat: (counts) => this.host.resetHeat(counts),
        activity: (stacks, touched) =>
          this.host.postActivity({ t: Date.now() / 1000, stacks, touched }),
        state: (state) => {
          this.host.setReplayState({ ...state, active: true, label });
          if (!state.playing && player.ended) this.resolveEnd();
        },
      },
      realClock,
    );
    this.player = player;
    void vscode.commands.executeCommand('setContext', 'tracewave.replaying', true);
    player.start();
    if (recording.truncated) {
      void vscode.window.showWarningMessage(
        'Tracewave: this recording reached its size limit; the end of the run is missing.',
      );
    }
  }

  replayLast(): void {
    const recording = this.host.lastRecording;
    if (!recording) {
      void vscode.window.showInformationMessage('Tracewave: no run recorded yet.');
      return;
    }
    this.start(recording);
  }

  play(speed?: number): void {
    if (speed !== undefined) this.player?.setSpeed(speed);
    this.player?.play();
  }

  /** Resolves when the replay reaches its end (or closes). */
  whenEnded(): Promise<void> {
    if (!this.player || this.player.ended) return Promise.resolve();
    return new Promise((resolve) => this.endWaiters.push(resolve));
  }

  close(): void {
    if (!this.player) return;
    this.player.dispose();
    this.player = undefined;
    this.resolveEnd();
    this.host.setRunState('idle');
    this.host.setReplayState({ active: false, playing: false, t: 0, duration: 0 });
    this.host.showStatic();
    this.host.resetHeat(this.heatBefore ?? new Map());
    this.heatBefore = undefined;
    void vscode.commands.executeCommand('setContext', 'tracewave.replaying', false);
  }

  async save(): Promise<vscode.Uri | undefined> {
    const recording = this.host.lastRecording;
    if (!recording) {
      void vscode.window.showInformationMessage('Tracewave: no run recorded yet.');
      return undefined;
    }
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const name = `${safeName(recording.header.label)}-${stamp(recording.header.created)}${RECORDING_EXTENSION}`;
    const target = await vscode.window.showSaveDialog({
      title: 'Save Tracewave Recording',
      ...(folder ? { defaultUri: vscode.Uri.joinPath(folder, name) } : {}),
      filters: { 'Tracewave recordings': ['jsonl'] },
    });
    if (!target) return undefined;
    await this.writeTo(target, recording);
    void vscode.window.showInformationMessage(
      `Tracewave: saved the recording to ${vscode.workspace.asRelativePath(target)}.`,
    );
    return target;
  }

  async writeTo(target: vscode.Uri, recording: Recording): Promise<void> {
    await vscode.workspace.fs.writeFile(
      target,
      new TextEncoder().encode(serializeRecording(recording)),
    );
    log.info(`Saved recording (${recording.frames.length} updates) to ${target.fsPath}`);
  }

  /** Asks for a recording file (or takes `uri`) and replays it. */
  async open(uri?: vscode.Uri): Promise<Recording | undefined> {
    let target = uri;
    if (!target) {
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
      const picked = await vscode.window.showOpenDialog({
        title: 'Open Tracewave Recording',
        canSelectMany: false,
        ...(folder ? { defaultUri: folder } : {}),
        filters: { 'Tracewave recordings': ['jsonl'] },
      });
      target = picked?.[0];
    }
    if (!target) return undefined;
    let recording: Recording;
    try {
      const bytes = await vscode.workspace.fs.readFile(target);
      recording = parseRecording(new TextDecoder().decode(bytes));
    } catch (error) {
      const reason =
        error instanceof RecordingError || error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`Tracewave: can't open this recording: ${reason}`);
      return undefined;
    }
    const file = target.path.slice(target.path.lastIndexOf('/') + 1);
    this.start(recording, file.replace(RECORDING_EXTENSION, '') || recording.header.label);
    return recording;
  }

  dispose(): void {
    this.player?.dispose();
    this.player = undefined;
    this.resolveEnd();
  }

  private handle(message: ReplayControlMessage): void {
    switch (message.type) {
      case 'replay/start':
        this.replayLast();
        break;
      case 'replay/play':
        this.player?.play();
        break;
      case 'replay/pause':
        this.player?.pause();
        break;
      case 'replay/seek':
        this.player?.seek(message.t);
        break;
      case 'replay/speed':
        this.player?.setSpeed(message.speed);
        break;
      case 'replay/close':
        this.close();
        break;
    }
  }

  private resolveEnd(): void {
    const waiters = this.endWaiters;
    this.endWaiters = [];
    for (const resolve of waiters) resolve();
  }
}

function safeName(label: string): string {
  const base = label.replace(/^[^·]*·\s*/, '').replace(/\.[^.]+$/, '');
  return base.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'run';
}

/** 2026-12-19T10:04:05.000Z → 20261219-100405 (local time). */
function stamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'recording';
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
