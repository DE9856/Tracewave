import { spawn } from 'node:child_process';
import { delimiter } from 'node:path';
import * as vscode from 'vscode';
import { parseStaticMapOutput, type FileRecord } from '../core/static-graph';
import { findPython, type PythonCommand } from './live/python-env';
import { log } from './log';

const TIMEOUT_MS = 120_000;

/**
 * Maps Python files with the bundled stdlib mapper (python/tracewave_tracer/static_map.py),
 * for when no language server provides symbols (VSCodium, a missing or broken Pylance).
 */
export class PythonMapper {
  private python: Promise<PythonCommand | undefined> | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly folder: vscode.WorkspaceFolder,
  ) {}

  /** Records for `paths` (workspace-relative), or undefined when Python can't be run. */
  async map(paths: readonly string[]): Promise<FileRecord[] | undefined> {
    this.python ??= findPython(this.folder);
    const python = await this.python;
    if (!python) {
      this.python = undefined; // try again next time (the user may install or select one)
      log.warn(
        'No Python 3.9+ found for the built-in Python mapper; Python files stay off the map.',
      );
      return undefined;
    }
    const request = JSON.stringify({ root: this.folder.uri.fsPath, files: paths });
    const tracerPath = vscode.Uri.joinPath(this.extensionUri, 'python').fsPath;
    const output = await run(python, ['-m', 'tracewave_tracer.static_map'], request, {
      ...process.env,
      PYTHONPATH: [tracerPath, process.env['PYTHONPATH']]
        .filter((p): p is string => typeof p === 'string' && p !== '')
        .join(delimiter),
      PYTHONIOENCODING: 'utf-8',
      PYTHONDONTWRITEBYTECODE: '1',
    });
    if (output === undefined) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(output) as unknown;
    } catch {
      log.warn('The built-in Python mapper returned invalid output.');
      return undefined;
    }
    const { records, errors } = parseStaticMapOutput(parsed);
    for (const error of errors.slice(0, 20)) log.info(`Built-in Python mapper skipped ${error}`);
    return records;
  }
}

function run(
  python: PythonCommand,
  args: string[],
  input: string,
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn(python.command, [...python.args, ...args], { env, windowsHide: true });
    const out: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => {
      log.warn('The built-in Python mapper timed out.');
      child.kill();
    }, TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
    child.on('error', (error) => {
      clearTimeout(timer);
      log.warn(`Could not run the built-in Python mapper: ${error.message}`);
      resolve(undefined);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        log.warn(`The built-in Python mapper failed (exit ${code}): ${err.slice(0, 500)}`);
        resolve(undefined);
        return;
      }
      resolve(Buffer.concat(out).toString('utf8'));
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}
