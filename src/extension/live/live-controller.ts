import { delimiter } from 'node:path';
import * as vscode from 'vscode';
import { LiveSession, type LiveUpdate, type TracerCode } from '../../core/live-session';
import { Resolver } from '../../core/resolver';
import type { Graph, NodeId } from '../../shared/model';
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

/** "Run with Live Map": runs a Python file under the bundled tracer and animates the map. */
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

  /** Runs `file` (default: the active Python editor) and resolves when the program exits. */
  async run(file?: vscode.Uri, python?: PythonCommand): Promise<LiveResult | undefined> {
    if (this.current) {
      void vscode.window.showInformationMessage('Tracewave: a live run is already in progress.');
      return undefined;
    }
    const target = file ?? activePythonFile();
    if (!target) {
      void vscode.window.showInformationMessage('Tracewave: open a Python file to run it live.');
      return undefined;
    }
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === target.toString());
    if (open?.isDirty) await open.save();

    const folder = vscode.workspace.getWorkspaceFolder(target);
    const interpreter = python ?? (await findPython(folder));
    if (!interpreter) {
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
        const counts = new Map(pending.touched.map((t) => [t.node, t.count]));
        for (const t of update.touched) counts.set(t.node, (counts.get(t.node) ?? 0) + t.count);
        pending = { ...update, touched: [...counts].map(([node, count]) => ({ node, count })) };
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
    const tracerPath = vscode.Uri.joinPath(this.extensionUri, 'python').fsPath;
    const cwd = folder?.uri.fsPath ?? vscode.Uri.joinPath(target, '..').fsPath;
    const process = new LiveProcess({
      python: interpreter,
      args: ['-m', 'tracewave_tracer', target.fsPath],
      cwd,
      title: `Tracewave: ${name}`,
      env: {
        TRACEWAVE_PORT: String(port),
        TRACEWAVE_TOKEN: server.token,
        TRACEWAVE_ROOT: cwd,
        PYTHONPATH: [tracerPath, globalThis.process.env['PYTHONPATH']]
          .filter((p): p is string => typeof p === 'string' && p !== '')
          .join(delimiter),
        PYTHONUNBUFFERED: '1',
        PYTHONIOENCODING: 'utf-8',
      },
    });
    this.current = { process, server };
    this.host.setRunState('live', `Live · ${name}`);
    this.status.text = `$(debug-stop) Tracewave: ${name}`;
    this.status.show();
    void vscode.commands.executeCommand('setContext', 'tracewave.liveRunning', true);
    log.info(
      `Live run: ${interpreter.command} ${interpreter.args.join(' ')} -m tracewave_tracer ${target.fsPath}`,
    );

    const exitCode = await new Promise<number | undefined>((resolveExit) => {
      process.onExit(resolveExit);
      process.start();
    });
    // The socket may still hold the last batch and bye: give it a moment.
    await waitUntil(() => session.done, 1000);
    server.close();
    clearTimeout(timer);
    pending = undefined;
    this.host.postActivity({ t: Date.now() / 1000, stacks: [], touched: [] });
    this.host.setRunState('idle');
    this.highlighter.clear();
    this.status.hide();
    void vscode.commands.executeCommand('setContext', 'tracewave.liveRunning', false);
    this.current = undefined;
    const traced = session.hello !== undefined;
    log.info(
      `Live run ended: exit ${exitCode ?? 'unknown'}, ${traced ? `traced with ${session.hello?.impl} on Python ${session.hello?.py}` : 'untraced'}`,
    );
    return { exitCode, seen: [...seen], output: process.output, traced };
  }
}

function activePythonFile(): vscode.Uri | undefined {
  const doc = vscode.window.activeTextEditor?.document;
  return doc && doc.uri.scheme === 'file' && doc.languageId === 'python' ? doc.uri : undefined;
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
