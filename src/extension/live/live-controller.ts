import { delimiter } from 'node:path';
import * as vscode from 'vscode';
import { LiveSession, type LiveUpdate, type TracerCode } from '../../core/live-session';
import { Resolver } from '../../core/resolver';
import type { Graph, NodeId } from '../../shared/model';
import type { NodeTime, ThreadStack } from '../../shared/protocol';
import { LineHighlighter } from '../decorations';
import { log } from '../log';
import type { MapHost } from '../map-host';
import { LiveProcess } from './launcher';
import { findPython, type PythonCommand } from './python-env';
import { LiveServer } from './server';

const UPDATE_MS = 33; // at most ~30 map updates a second

export interface LiveResult {
  exitCode: number | undefined;
  /** Every node that was on a stack or entered during the run. */
  seen: NodeId[];
  output: string;
  /** Whether the tracer connected (false: the program ran untraced). */
  traced: boolean;
}

/** Workspace-relative path of a file, if it is inside the mapped folder. */
export type RelativePath = (uri: vscode.Uri) => string | undefined;

/**
 * "Run with Live Map": runs a Python file under the bundled tracer, or a JavaScript/TypeScript
 * file under Node with the bundled inspector-based tracer, and animates the map.
 */
export class LiveController implements vscode.Disposable {
  private readonly highlighter = new LineHighlighter();
  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  private current: { process: LiveProcess; server: LiveServer } | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly host: MapHost,
    private readonly relative: RelativePath,
  ) {
    this.status.command = 'tracewave.stopLive';
    this.status.tooltip = 'Stop the live run';
  }

  get running(): boolean {
    return this.current !== undefined;
  }

  stop(): void {
    this.current?.process.stop();
  }

  dispose(): void {
    this.stop();
    this.highlighter.dispose();
    this.status.dispose();
  }

  /**
   * Runs `file` (default: the active Python, JavaScript or TypeScript editor) and resolves when
   * the program exits. `interpreter` overrides Python or Node (tests).
   */
  async run(file?: vscode.Uri, interpreter?: PythonCommand): Promise<LiveResult | undefined> {
    if (this.current) {
      void vscode.window.showInformationMessage('Tracewave: a live run is already in progress.');
      return undefined;
    }
    const target = file ?? activeRunnableFile();
    if (!target) {
      void vscode.window.showInformationMessage(
        'Tracewave: open a Python, JavaScript or TypeScript file to run it live.',
      );
      return undefined;
    }
    const node = isNodeFile(target);
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === target.toString());
    if (open?.isDirty) await open.save();

    const folder = vscode.workspace.getWorkspaceFolder(target);
    const runtime = interpreter ?? (node ? nodeCommand() : await findPython(folder));
    if (!runtime) {
      void vscode.window.showErrorMessage(
        'Tracewave: no Python 3.9+ found. Select an interpreter in the Python extension or set "tracewave.pythonPath".',
      );
      return undefined;
    }

    this.host.show();
    const name = target.path.slice(target.path.lastIndexOf('/') + 1);
    const seen = new Set<NodeId>();
    let resolver: { graph: Graph; resolver: Resolver } | undefined;
    const resolve = (code: TracerCode): NodeId | undefined => {
      const path = this.relative(vscode.Uri.file(code.file));
      if (path === undefined) return undefined;
      const graph = this.host.currentGraph;
      if (resolver?.graph !== graph) resolver = { graph, resolver: new Resolver(graph.nodes) };
      return resolver.resolver.resolveCode(path, code.line - 1, code.name);
    };
    const session = new LiveSession(resolve);
    let lastGraph = this.host.currentGraph;

    // Coalesce batches: latest stacks and line, summed counts.
    let pending: LiveUpdate | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = (): void => {
      timer = undefined;
      const update = pending;
      pending = undefined;
      if (!update) return;
      this.host.postActivity({
        t: Date.now() / 1000,
        stacks: update.stacks,
        touched: update.touched,
        ...(update.errors ? { errors: update.errors } : {}),
        ...(update.exceptions ? { exceptions: update.exceptions } : {}),
        ...(update.time ? { time: update.time } : {}),
      });
      const line = update.line;
      if (line && lineHighlightEnabled())
        this.highlighter.set(vscode.Uri.file(line.file), line.line);
      else if (update.stacks.length === 0) this.highlighter.clear();
    };
    const onUpdate = (update: LiveUpdate): void => {
      for (const stack of update.stacks) for (const id of stack.frames) seen.add(id);
      for (const { node } of update.touched) seen.add(node);
      if (pending) {
        const merged: LiveUpdate = {
          ...update,
          stacks: mergeEntered(pending.stacks, update.stacks),
          touched: sumCounts(pending.touched, update.touched),
        };
        const errors = sumCounts(pending.errors ?? [], update.errors ?? []);
        if (errors.length > 0) merged.errors = errors;
        else delete merged.errors;
        // The newer exception per node wins.
        const exceptions = new Map(
          [...(pending.exceptions ?? []), ...(update.exceptions ?? [])].map((e) => [e.node, e]),
        );
        if (exceptions.size > 0) merged.exceptions = [...exceptions.values()];
        else delete merged.exceptions;
        const time = sumTimes(pending.time ?? [], update.time ?? []);
        if (time.length > 0) merged.time = time;
        else delete merged.time;
        pending = merged;
      } else {
        pending = update;
      }
      timer ??= setTimeout(flush, UPDATE_MS);
    };

    const server = new LiveServer({
      onMessage: (message) => {
        if (this.host.currentGraph !== lastGraph) {
          lastGraph = this.host.currentGraph;
          session.invalidate();
        }
        const update = session.handle(message);
        if (update) onUpdate(update);
      },
      onClose: () => undefined,
    });
    const port = await server.listen();
    const cwd = folder?.uri.fsPath ?? vscode.Uri.joinPath(target, '..').fsPath;
    const env: Record<string, string> = {
      TRACEWAVE_PORT: String(port),
      TRACEWAVE_TOKEN: server.token,
      TRACEWAVE_ROOT: cwd,
    };
    const mode = liveMode();
    if (mode === 'sampled') env['TRACEWAVE_MODE'] = 'sample';
    else if (mode === 'counts') env['TRACEWAVE_MODE'] = 'counts';
    let args: string[];
    if (node) {
      const preload = vscode.Uri.joinPath(this.extensionUri, 'dist', 'node-tracer', 'preload.cjs');
      args = ['--require', preload.fsPath, target.fsPath];
    } else {
      const tracerPath = vscode.Uri.joinPath(this.extensionUri, 'python').fsPath;
      args = ['-m', 'tracewave_tracer', target.fsPath];
      env['PYTHONPATH'] = [tracerPath, globalThis.process.env['PYTHONPATH']]
        .filter((p): p is string => typeof p === 'string' && p !== '')
        .join(delimiter);
      env['PYTHONUNBUFFERED'] = '1';
      env['PYTHONIOENCODING'] = 'utf-8';
    }
    const process = new LiveProcess({
      python: runtime,
      args,
      cwd,
      title: `Tracewave: ${name}`,
      env,
    });
    this.current = { process, server };
    // Only sampled runs are flagged: their call counts are estimates.
    const badge = mode === 'sampled' ? ' · sampled' : '';
    this.host.setRunState('live', `Live · ${name}${badge}`);
    this.status.text = `$(debug-stop) Tracewave: ${name}`;
    this.status.show();
    void vscode.commands.executeCommand('setContext', 'tracewave.liveRunning', true);
    log.info(`Live run: ${[runtime.command, ...runtime.args, ...args].join(' ')}`);

    const exitCode = await new Promise<number | undefined>((resolveExit) => {
      process.onExit(resolveExit);
      process.start();
    });
    // The socket may still hold the last batch and bye: give it a moment.
    await waitUntil(() => session.done, 1000);
    server.close();
    // Send what is still waiting: a short script's calls often all arrive in its final batch.
    clearTimeout(timer);
    timer = undefined;
    flush();
    this.host.postActivity({ t: Date.now() / 1000, stacks: [], touched: [] });
    this.host.setRunState('idle');
    this.highlighter.clear();
    this.status.hide();
    void vscode.commands.executeCommand('setContext', 'tracewave.liveRunning', false);
    this.current = undefined;
    const traced = session.hello !== undefined;
    log.info(
      `Live run ended: exit ${exitCode ?? 'unknown'}, ${traced ? `traced with ${session.hello?.impl} on ${node ? 'Node' : 'Python'} ${session.hello?.py}` : 'untraced'}`,
    );
    return { exitCode, seen: [...seen], output: process.output, traced };
  }
}

/** The newer stacks, with each thread's calls from the older update added in. */
function mergeEntered(older: readonly ThreadStack[], newer: readonly ThreadStack[]): ThreadStack[] {
  const before = new Map(older.map((s) => [s.thread, s.entered]));
  return newer.map((s) => {
    const previous = before.get(s.thread);
    if (!previous || s.entered === undefined) return s;
    return { ...s, entered: sumCounts(previous, s.entered) };
  });
}

function sumCounts(
  a: readonly { node: NodeId; count: number }[],
  b: readonly { node: NodeId; count: number }[],
): { node: NodeId; count: number }[] {
  const counts = new Map(a.map((t) => [t.node, t.count]));
  for (const t of b) counts.set(t.node, (counts.get(t.node) ?? 0) + t.count);
  return [...counts].map(([node, count]) => ({ node, count }));
}

function sumTimes(a: readonly NodeTime[], b: readonly NodeTime[]): NodeTime[] {
  const times = new Map(a.map((t) => [t.node, { ...t }]));
  for (const t of b) {
    const sum = times.get(t.node);
    if (sum) {
      sum.total += t.total;
      sum.own += t.own;
    } else {
      times.set(t.node, { ...t });
    }
  }
  return [...times.values()];
}

/**
 * `tracewave.liveMode`: trace every call (exact), count every call and sample the rest (counts),
 * or sample everything (sampled). Node treats counts as exact: its stacks and times are sampled
 * anyway.
 */
function liveMode(): 'exact' | 'counts' | 'sampled' {
  const mode = vscode.workspace.getConfiguration('tracewave').get<string>('liveMode', 'counts');
  return mode === 'sampled' || mode === 'exact' ? mode : 'counts';
}

const NODE_FILE = /\.(?:[cm]?js|[cm]?ts)$/i;

/** Files run with Node: JavaScript, and TypeScript through Node's own type stripping (22.18+). */
export function isNodeFile(uri: vscode.Uri): boolean {
  return NODE_FILE.test(uri.path);
}

function activeRunnableFile(): vscode.Uri | undefined {
  const doc = vscode.window.activeTextEditor?.document;
  if (!doc || doc.uri.scheme !== 'file') return undefined;
  return doc.languageId === 'python' || isNodeFile(doc.uri) ? doc.uri : undefined;
}

function nodeCommand(): PythonCommand {
  const configured = vscode.workspace.getConfiguration('tracewave').get<string>('nodePath', '');
  return { command: configured.trim() || 'node', args: [] };
}

function lineHighlightEnabled(): boolean {
  return vscode.workspace.getConfiguration('tracewave').get<boolean>('liveLineHighlight', true);
}

async function waitUntil(condition: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
