import * as vscode from 'vscode';
import { isIncluded } from '../core/glob';
import { platformOf, toWorkspaceRelative } from '../core/paths';
import { runPool } from '../core/pool';
import { Resolver } from '../core/resolver';
import { buildGraph, type CallRecord, type FileRecord } from '../core/static-graph';
import type { Graph, NodeId } from '../shared/model';
import type { MapStatusMessage } from '../shared/protocol';
import { excludeGlob, readMapSettings, type MapSettings } from './config';
import { log } from './log';
import type { MapCache } from './map-cache';

/** Files mapped in parallel. Each needs two language-server requests per function. */
const CONCURRENCY = 4;
/** Backoff while a language server is still starting (it answers "no provider" or nothing). */
const RETRY_MS = [500, 1000, 2000, 4000, 8000, 8000];
const UPDATE_DEBOUNCE_MS = 500;
const FUNCTION_KINDS: ReadonlySet<vscode.SymbolKind> = new Set([
  vscode.SymbolKind.Function,
  vscode.SymbolKind.Method,
  vscode.SymbolKind.Constructor,
]);

export interface MapperEvents {
  onGraph(graph: Graph): void;
  onStatus(status: Omit<MapStatusMessage, 'type'>): void;
}

interface FoundFunction {
  qualname: string;
  range: [number, number];
  /** Where to ask for the call hierarchy: the function's name. */
  position: vscode.Position;
}

type Symbols = (vscode.DocumentSymbol | vscode.SymbolInformation)[];

/**
 * Builds the static map of one workspace folder from language servers: document symbols give
 * the functions, call hierarchy gives who calls whom. Results are cached per file; files are
 * re-mapped when they change on disk.
 */
export class StaticMapper implements vscode.Disposable {
  private readonly records = new Map<string, FileRecord>();
  private readonly pending = new Set<string>();
  private readonly unsupported = new Set<string>();
  private readonly withSymbols = new Set<string>();
  /** Per file type: call hierarchy has answered once ('ready'), or never did while we waited. */
  private readonly callHierarchy = new Map<string, 'ready' | 'missing'>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly platform = platformOf(process.platform);
  private settings: MapSettings;
  private crawl: vscode.CancellationTokenSource | undefined;
  private updateTimer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<void> = Promise.resolve();
  private resolver = new Resolver([]);
  private disposed = false;

  constructor(
    private readonly root: vscode.Uri,
    private readonly cache: MapCache,
    private readonly events: MapperEvents,
  ) {
    this.settings = readMapSettings(root);
    void this.serially(() => this.cache.load());
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(root, '**/*'),
    );
    this.disposables.push(
      watcher,
      watcher.onDidCreate((uri) => this.schedule(uri)),
      watcher.onDidChange((uri) => this.schedule(uri)),
      watcher.onDidDelete((uri) => this.remove(uri)),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (
          event.affectsConfiguration('tracewave') ||
          event.affectsConfiguration('files.exclude')
        ) {
          this.settings = readMapSettings(root);
          void this.mapAll();
        }
      }),
    );
  }

  /** The workspace-relative path of `uri`, if it is inside the mapped folder. */
  relative(uri: vscode.Uri): string | undefined {
    if (uri.scheme !== this.root.scheme) return undefined;
    const path = toWorkspaceRelative(this.root.fsPath, uri.fsPath, this.platform);
    return path === '' ? undefined : path;
  }

  /** The node for a position: the innermost function there, else its file. */
  nodeAt(uri: vscode.Uri, line: number): NodeId | undefined {
    const path = this.relative(uri);
    return path === undefined ? undefined : this.resolver.resolve(path, line);
  }

  /** Resolves once no crawl or update is running or queued. */
  async whenIdle(): Promise<void> {
    let seen: Promise<void> | undefined;
    while (seen !== this.queue) {
      seen = this.queue;
      await seen;
    }
  }

  /** Maps every included file, reusing cached results unless `force`. */
  mapAll(force = false): Promise<void> {
    this.crawl?.cancel();
    const crawl = new vscode.CancellationTokenSource();
    this.crawl = crawl;
    return this.serially(() => this.runCrawl(crawl.token, force));
  }

  dispose(): void {
    this.disposed = true;
    this.crawl?.cancel();
    clearTimeout(this.updateTimer);
    for (const d of this.disposables.splice(0)) d.dispose();
  }

  // ---- crawling ----

  private async runCrawl(token: vscode.CancellationToken, force: boolean): Promise<void> {
    if (token.isCancellationRequested) return;
    const started = Date.now();
    if (force) {
      this.cache.clear();
      this.records.clear();
      this.unsupported.clear();
      this.callHierarchy.clear();
    }
    this.events.onStatus({ state: 'mapping', done: 0, total: 0 });

    const { include, exclude, maxFiles } = this.settings;
    const uris = await vscode.workspace.findFiles(
      new vscode.RelativePattern(this.root, include),
      excludeGlob(exclude),
      maxFiles + 1,
      token,
    );
    if (uris.length > maxFiles) {
      uris.length = maxFiles;
      void vscode.window.showWarningMessage(
        `Tracewave: mapping only the first ${maxFiles} files. Narrow "tracewave.include" or raise "tracewave.maxFiles".`,
      );
    }
    const files = uris.flatMap((uri) => {
      const path = this.relative(uri);
      return path === undefined ? [] : [{ uri, path }];
    });
    const present = new Set(files.map((f) => f.path));
    for (const path of [...this.records.keys()]) if (!present.has(path)) this.records.delete(path);
    this.cache.retain(present);

    // Reuse cached records for files that haven't changed.
    const todo: { uri: vscode.Uri; path: string; stat: vscode.FileStat }[] = [];
    await runPool(
      files,
      16,
      async (file) => {
        const stat = await statOrUndefined(file.uri);
        if (!stat) return;
        const cached = this.cache.get(file.path, stat);
        if (cached) this.records.set(file.path, cached);
        else todo.push({ ...file, stat });
      },
      token,
    );
    if (token.isCancellationRequested) return;
    if (this.records.size > 0) this.emit();

    const total = files.length;
    let done = total - todo.length;
    let lastReport = 0;
    this.events.onStatus({ state: 'mapping', done, total });
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: 'Tracewave' },
      async (progress) => {
        await runPool(
          todo,
          CONCURRENCY,
          async (file) => {
            const mapped = await this.mapFile(file.uri, file.path, token);
            if (mapped && !token.isCancellationRequested) {
              this.records.set(file.path, mapped.record);
              if (mapped.complete) this.cache.set(file.path, file.stat, mapped.record);
            }
            done++;
            if (Date.now() - lastReport > 250 || done === total) {
              lastReport = Date.now();
              progress.report({ message: `mapping ${done}/${total}` });
              this.events.onStatus({ state: 'mapping', done, total });
            }
          },
          token,
        );
      },
    );
    if (token.isCancellationRequested) return;
    this.emit();
    this.events.onStatus({ state: 'idle', done, total });
    log.info(
      `Mapped ${total} files (${total - todo.length} from cache) in ${Date.now() - started} ms`,
    );
  }

  /**
   * Symbols and outgoing calls of one file, or undefined when no language server handles it.
   * `complete` is false when the calls may be missing (the server never answered), so the
   * result is not cached.
   */
  private async mapFile(
    uri: vscode.Uri,
    path: string,
    token: vscode.CancellationToken,
  ): Promise<{ record: FileRecord; complete: boolean } | undefined> {
    const ext = extensionOf(path);
    if (this.unsupported.has(ext)) return undefined;

    let symbols = await documentSymbols(uri);
    // A language server that is still starting answers "no provider" (undefined) or, for some,
    // an empty list. Retry until this file type has produced symbols at least once.
    for (const delay of RETRY_MS) {
      const settled = symbols !== undefined && (symbols.length > 0 || this.withSymbols.has(ext));
      if (settled || token.isCancellationRequested) break;
      await sleep(delay);
      symbols = await documentSymbols(uri);
    }
    if (token.isCancellationRequested) return undefined;
    if (symbols === undefined) {
      if (!this.unsupported.has(ext)) {
        this.unsupported.add(ext);
        log.info(`No symbol provider for *${ext} files: install a language extension to map them.`);
      }
      return undefined;
    }
    if (symbols.length > 0) this.withSymbols.add(ext);

    const functions = flattenSymbols(symbols);
    const calls: CallRecord[] = [];
    let complete = true;
    for (const [i, fn] of functions.entries()) {
      if (token.isCancellationRequested) break;
      let found = await this.outgoingCalls(uri, fn);
      // Some servers (TypeScript) answer symbols before call hierarchy works and return nothing
      // meanwhile. Until this file type has answered once, wait on the first function.
      if (i === 0 && found === undefined && !this.callHierarchy.has(ext)) {
        for (const delay of RETRY_MS) {
          if (token.isCancellationRequested) break;
          await sleep(delay);
          found = await this.outgoingCalls(uri, fn);
          if (found !== undefined) break;
        }
        if (token.isCancellationRequested) return undefined;
        if (found === undefined && !this.callHierarchy.has(ext)) {
          this.callHierarchy.set(ext, 'missing');
          complete = false;
          log.info(`No call hierarchy for *${ext} files: the map shows functions without calls.`);
        }
      }
      if (found !== undefined) this.callHierarchy.set(ext, 'ready');
      calls.push(...(found ?? []));
    }
    if (this.callHierarchy.get(ext) === 'missing') complete = false;
    const record = {
      path,
      functions: functions.map(({ qualname, range }) => ({ qualname, range })),
      calls,
    };
    return { record, complete };
  }

  /** The function's calls into the workspace, or undefined when no call hierarchy item exists. */
  private async outgoingCalls(
    uri: vscode.Uri,
    fn: FoundFunction,
  ): Promise<CallRecord[] | undefined> {
    try {
      const items = await vscode.commands.executeCommand<vscode.CallHierarchyItem[] | undefined>(
        'vscode.prepareCallHierarchy',
        uri,
        fn.position,
      );
      const item = items?.[0];
      if (!item) return undefined;
      const calls = await vscode.commands.executeCommand<
        vscode.CallHierarchyOutgoingCall[] | undefined
      >('vscode.provideOutgoingCalls', item);
      return (calls ?? []).flatMap((call) => {
        const toPath = this.relative(call.to.uri);
        if (toPath === undefined) return []; // outside the workspace (libraries): not mapped
        return [
          {
            from: fn.qualname,
            toPath,
            toLine: call.to.selectionRange.start.line,
            toName: call.to.name,
            count: Math.max(1, call.fromRanges.length),
          },
        ];
      });
    } catch (error) {
      log.debug(`call hierarchy failed for ${fn.qualname} in ${uri.fsPath}: ${String(error)}`);
      return undefined;
    }
  }

  // ---- incremental updates ----

  private schedule(uri: vscode.Uri): void {
    const path = this.relative(uri);
    if (path === undefined || !isIncluded(path, this.settings.include, this.settings.exclude)) {
      return;
    }
    this.pending.add(path);
    clearTimeout(this.updateTimer);
    this.updateTimer = setTimeout(() => void this.flushPending(), UPDATE_DEBOUNCE_MS);
  }

  private remove(uri: vscode.Uri): void {
    const path = this.relative(uri);
    if (path === undefined) return;
    // A deleted folder arrives as one event: drop every file below it too.
    const removed = [...this.records.keys()].filter((p) => p === path || p.startsWith(`${path}/`));
    if (removed.length === 0) return;
    void this.serially(async () => {
      for (const p of removed) {
        this.records.delete(p);
        this.cache.delete(p);
      }
      this.emit();
    });
  }

  private flushPending(): Promise<void> {
    const paths = [...this.pending];
    this.pending.clear();
    return this.serially(async () => {
      const token = new vscode.CancellationTokenSource().token;
      await runPool(paths, CONCURRENCY, async (path) => {
        const uri = vscode.Uri.joinPath(this.root, ...path.split('/'));
        const stat = await statOrUndefined(uri);
        if (!stat || stat.type !== vscode.FileType.File) return;
        const mapped = await this.mapFile(uri, path, token);
        if (mapped) {
          this.records.set(path, mapped.record);
          if (mapped.complete) this.cache.set(path, stat, mapped.record);
        }
      });
      this.emit();
      log.debug(`Re-mapped ${paths.join(', ')}`);
    });
  }

  // ---- helpers ----

  private emit(): void {
    if (this.disposed) return;
    const graph = buildGraph(this.records.values());
    this.resolver = new Resolver(graph.nodes);
    this.events.onGraph(graph);
  }

  /** Runs crawls and updates one at a time, so they never interleave. */
  private serially(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task, task).catch((error: unknown) => {
      log.error(`Static map failed: ${String(error)}`);
    });
    this.queue = run;
    return run;
  }
}

/** Functions, methods and constructors, named with their containers (`Class.method`). */
export function flattenSymbols(symbols: Symbols): FoundFunction[] {
  const found: FoundFunction[] = [];
  // VS Code returns objects that are both DocumentSymbol and SymbolInformation when the provider
  // gives a tree, so test for `children`: only the tree has the name position (selectionRange).
  const first = symbols[0];
  if (first && !('children' in first)) {
    for (const s of symbols as vscode.SymbolInformation[]) {
      if (!FUNCTION_KINDS.has(s.kind)) continue;
      const range = s.location.range;
      found.push({
        qualname: s.containerName ? `${s.containerName}.${s.name}` : s.name,
        range: [range.start.line, range.end.line],
        position: range.start,
      });
    }
    return found;
  }
  const walk = (list: readonly vscode.DocumentSymbol[], prefix: string): void => {
    for (const s of list) {
      if (FUNCTION_KINDS.has(s.kind)) {
        found.push({
          qualname: prefix + s.name,
          range: [s.range.start.line, s.range.end.line],
          position: s.selectionRange.start,
        });
      }
      walk(s.children, `${prefix}${s.name}.`);
    }
  };
  walk(symbols as vscode.DocumentSymbol[], '');
  return found;
}

async function documentSymbols(uri: vscode.Uri): Promise<Symbols | undefined> {
  try {
    return await vscode.commands.executeCommand<Symbols | undefined>(
      'vscode.executeDocumentSymbolProvider',
      uri,
    );
  } catch (error) {
    log.debug(`document symbols failed for ${uri.fsPath}: ${String(error)}`);
    return undefined;
  }
}

async function statOrUndefined(uri: vscode.Uri): Promise<vscode.FileStat | undefined> {
  try {
    return await vscode.workspace.fs.stat(uri);
  } catch {
    return undefined;
  }
}

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot) : name;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
