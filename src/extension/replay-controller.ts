import * as vscode from 'vscode';
import {
  parseRecording,
  RECORDING_EXTENSION,
  RecordingError,
  serializeRecording,
  type Recording,
} from '../core/recording';
import { compareRuns, mergeGraphs, summarize } from '../core/compare';
import { ReplayPlayer, type Clock } from '../core/replay';
import type { ReplayControlMessage } from '../shared/protocol';
import { log } from './log';
import type { MapHost, RunTotals } from './map-host';

const realClock: Clock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Replays recordings on the map, and saves and opens `.tracewave.jsonl` files. */
export class ReplayController implements vscode.Disposable {
  private player: ReplayPlayer | undefined;
  /** Totals of the last real run, put back when the replay closes. */
  private heatBefore: RunTotals | undefined;
  private endWaiters: (() => void)[] = [];
  /** A comparison of two runs is on the map. */
  private comparing = false;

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
    this.heatBefore ??= this.host.totals();
    this.host.show();
    this.host.showReplay(recording.header.graph, recording.header.expanded);
    this.host.setRunState('replay', `Replay · ${label}`);
    const player = new ReplayPlayer(
      recording,
      {
        heat: (totals) => this.host.resetTotals(totals),
        activity: (update) => this.host.postActivity({ t: Date.now() / 1000, ...update }),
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
    this.closeCompare();
    if (!this.player) return;
    this.player.dispose();
    this.player = undefined;
    this.resolveEnd();
    this.host.setRunState('idle');
    this.host.setReplayState({ active: false, playing: false, t: 0, duration: 0 });
    this.host.showStatic();
    this.host.resetTotals(this.heatBefore ?? { counts: [] });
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
    const recording = await this.read(target);
    if (!recording) return undefined;
    const file = target.path.slice(target.path.lastIndexOf('/') + 1);
    this.start(recording, file.replace(RECORDING_EXTENSION, '') || recording.header.label);
    return recording;
  }

  /**
   * "Compare Recordings…": asks for the run before and the run after (the last run or a saved
   * file) and marks on the map how each function changed. `before`/`after` skip the questions.
   */
  async compare(
    before?: { recording: Recording; label: string },
    after?: { recording: Recording; label: string },
  ): Promise<number | undefined> {
    const first = before ?? (await this.pick('Compare runs: the run BEFORE the change'));
    if (!first) return undefined;
    const second = after ?? (await this.pick('Compare runs: the run AFTER the change'));
    if (!second) return undefined;
    if (this.host.runMode !== 'idle' && this.host.runMode !== 'replay') {
      void vscode.window.showInformationMessage(
        'Tracewave: stop the current run before comparing.',
      );
      return undefined;
    }
    this.close();
    const a = summarize(first.recording);
    const b = summarize(second.recording);
    const changes = compareRuns(a, b, {
      before: first.recording.header.graph,
      after: second.recording.header.graph,
    });
    const renamed = new Set(changes.flatMap((c) => (c.was === undefined ? [] : [c.was])));
    this.heatBefore ??= this.host.totals();
    this.host.show();
    this.host.showReplay(
      mergeGraphs(first.recording.header.graph, second.recording.header.graph, renamed),
      second.recording.header.expanded,
    );
    this.host.setRunState('replay', `Compare · ${first.label} → ${second.label}`);
    // The map shows the later run's counts, with the changes marked on top.
    this.host.resetTotals({
      counts: [...b.ran].map((node) => ({ node, count: b.calls.get(node) ?? 0 })),
      errors: [...b.errors].map(([node, count]) => ({ node, count })),
    });
    this.host.postCompare({
      type: 'compare',
      active: true,
      before: first.label,
      after: second.label,
      byTime: a.timed && b.timed,
      changes,
    });
    this.comparing = true;
    void vscode.commands.executeCommand('setContext', 'tracewave.comparing', true);
    log.info(`Compared ${first.label} with ${second.label}: ${changes.length} functions changed`);
    return changes.length;
  }

  closeCompare(): void {
    if (!this.comparing) return;
    this.comparing = false;
    this.host.postCompare({ type: 'compare', active: false });
    this.host.setRunState('idle');
    this.host.showStatic();
    this.host.resetTotals(this.heatBefore ?? { counts: [] });
    this.heatBefore = undefined;
    void vscode.commands.executeCommand('setContext', 'tracewave.comparing', false);
  }

  /** Asks for a recording: the last run, or a `.tracewave.jsonl` file. */
  private async pick(title: string): Promise<{ recording: Recording; label: string } | undefined> {
    const last = this.host.lastRecording;
    const items: (vscode.QuickPickItem & { id: 'last' | 'file' })[] = [];
    if (last) {
      items.push({ id: 'last', label: '$(history) Last run', description: last.header.label });
    }
    items.push({ id: 'file', label: '$(file) Open a recording…', description: '.tracewave.jsonl' });
    const choice =
      items.length === 1 ? items[0] : await vscode.window.showQuickPick(items, { title });
    if (!choice) return undefined;
    if (choice.id === 'last' && last) return { recording: last, label: 'last run' };
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const picked = await vscode.window.showOpenDialog({
      title,
      canSelectMany: false,
      ...(folder ? { defaultUri: folder } : {}),
      filters: { 'Tracewave recordings': ['jsonl'] },
    });
    const target = picked?.[0];
    if (!target) return undefined;
    const recording = await this.read(target);
    if (!recording) return undefined;
    const file = target.path.slice(target.path.lastIndexOf('/') + 1);
    return { recording, label: file.replace(RECORDING_EXTENSION, '') || recording.header.label };
  }

  /** Reads and parses a recording file; shows the reason when it can't. */
  async read(target: vscode.Uri): Promise<Recording | undefined> {
    try {
      const bytes = await vscode.workspace.fs.readFile(target);
      return parseRecording(new TextDecoder().decode(bytes));
    } catch (error) {
      const reason =
        error instanceof RecordingError || error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`Tracewave: can't open this recording: ${reason}`);
      return undefined;
    }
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
      case 'compare/start':
        void this.compare();
        break;
      case 'compare/close':
        this.closeCompare();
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
