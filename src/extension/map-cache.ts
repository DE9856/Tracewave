import * as vscode from 'vscode';
import type { FileRecord } from '../core/static-graph';
import { log } from './log';

const CACHE_VERSION = 1;
const FILE_NAME = 'static-map-v1.json';

interface Entry {
  mtime: number;
  size: number;
  record: FileRecord;
}

interface CacheFile {
  version: number;
  files: Record<string, Entry>;
}

/**
 * Per-file static-map records, persisted in the workspace storage folder and keyed by the file's
 * mtime and size, so reopening a project maps only what changed.
 */
export class MapCache {
  private entries = new Map<string, Entry>();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly folder: vscode.Uri | undefined) {}

  async load(): Promise<void> {
    if (!this.folder) return;
    try {
      const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(this.folder, FILE_NAME));
      const data = JSON.parse(new TextDecoder().decode(bytes)) as CacheFile;
      if (data.version === CACHE_VERSION && typeof data.files === 'object') {
        this.entries = new Map(Object.entries(data.files));
      }
    } catch {
      // No cache yet, or unreadable: start empty.
    }
  }

  get(path: string, stat: vscode.FileStat): FileRecord | undefined {
    const entry = this.entries.get(path);
    return entry && entry.mtime === stat.mtime && entry.size === stat.size
      ? entry.record
      : undefined;
  }

  set(path: string, stat: vscode.FileStat, record: FileRecord): void {
    this.entries.set(path, { mtime: stat.mtime, size: stat.size, record });
    this.saveSoon();
  }

  delete(path: string): void {
    if (this.entries.delete(path)) this.saveSoon();
  }

  /** Keeps only the given paths (drops files deleted while VS Code was closed). */
  retain(paths: ReadonlySet<string>): void {
    for (const path of [...this.entries.keys()]) if (!paths.has(path)) this.entries.delete(path);
    this.saveSoon();
  }

  clear(): void {
    this.entries.clear();
    this.saveSoon();
  }

  dispose(): void {
    if (this.saveTimer !== undefined) {
      clearTimeout(this.saveTimer);
      void this.save();
    }
  }

  private saveSoon(): void {
    if (!this.folder) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.save(), 2000);
  }

  private async save(): Promise<void> {
    this.saveTimer = undefined;
    if (!this.folder) return;
    const data: CacheFile = { version: CACHE_VERSION, files: Object.fromEntries(this.entries) };
    try {
      await vscode.workspace.fs.createDirectory(this.folder);
      await vscode.workspace.fs.writeFile(
        vscode.Uri.joinPath(this.folder, FILE_NAME),
        new TextEncoder().encode(JSON.stringify(data)),
      );
    } catch (error) {
      log.warn(`Could not save the map cache: ${String(error)}`);
    }
  }
}
