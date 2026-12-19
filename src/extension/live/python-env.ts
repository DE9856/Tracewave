import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import { log } from '../log';

export interface PythonCommand {
  command: string;
  /** Arguments that come before the tracer's (e.g. `-3` for the Windows `py` launcher). */
  args: string[];
}

/**
 * The interpreter for live runs: `tracewave.pythonPath`, else the Python extension's selected
 * interpreter, else the first of `py -3` / `python3` / `python` that runs.
 */
export async function findPython(
  folder: vscode.WorkspaceFolder | undefined,
): Promise<PythonCommand | undefined> {
  const configured = vscode.workspace
    .getConfiguration('tracewave', folder?.uri)
    .get<string>('pythonPath', '')
    .trim();
  if (configured) return { command: configured, args: [] };

  const selected = await selectedInterpreter(folder);
  if (selected && (await runs({ command: selected, args: [] }))) {
    return { command: selected, args: [] };
  }

  const fallbacks: PythonCommand[] =
    process.platform === 'win32'
      ? [
          { command: 'py', args: ['-3'] },
          { command: 'python', args: [] },
        ]
      : [
          { command: 'python3', args: [] },
          { command: 'python', args: [] },
        ];
  for (const candidate of fallbacks) {
    if (await runs(candidate)) return candidate;
  }
  return undefined;
}

async function selectedInterpreter(
  folder: vscode.WorkspaceFolder | undefined,
): Promise<string | undefined> {
  try {
    const commands = await vscode.commands.getCommands(true);
    if (!commands.includes('python.interpreterPath')) return undefined;
    const path = await vscode.commands.executeCommand<unknown>('python.interpreterPath', {
      workspaceFolder: folder?.uri.fsPath,
    });
    return typeof path === 'string' && path.trim() !== '' ? path : undefined;
  } catch (error) {
    log.debug(`python.interpreterPath failed: ${String(error)}`);
    return undefined;
  }
}

/** True when the interpreter starts and is Python 3.9 or newer. */
function runs(python: PythonCommand): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      python.command,
      [...python.args, '-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)'],
      { timeout: 10_000, windowsHide: true },
      (error) => resolve(!error),
    );
  });
}
