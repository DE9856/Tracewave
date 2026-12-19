import * as vscode from 'vscode';

let channel: vscode.LogOutputChannel | undefined;

/** Creates the "Tracewave" output channel. Call once from activate(). */
export function initLog(context: vscode.ExtensionContext): void {
  channel = vscode.window.createOutputChannel('Tracewave', { log: true });
  context.subscriptions.push(channel);
}

/** Logging for the extension host. Use this, never console.log. */
export const log = {
  debug: (msg: string): void => channel?.debug(msg),
  info: (msg: string): void => channel?.info(msg),
  warn: (msg: string): void => channel?.warn(msg),
  error: (msg: string | Error): void => channel?.error(msg),
};
