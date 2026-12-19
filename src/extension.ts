import * as vscode from 'vscode';
import { initLog, log } from './extension/log';
import { MapPanel, type MapStatus } from './extension/map-panel';

/** Returned from activate() for the integration tests only. Not a public API. */
export interface TracewaveTestApi {
  mapStatus(): MapStatus;
}

export function activate(context: vscode.ExtensionContext): TracewaveTestApi {
  initLog(context);
  context.subscriptions.push(
    vscode.commands.registerCommand('tracewave.openMap', () => {
      MapPanel.show(context.extensionUri);
    }),
    { dispose: () => MapPanel.disposeCurrent() },
  );
  log.info('Tracewave activated');
  return { mapStatus: () => MapPanel.status };
}

export function deactivate(): void {
  // Everything is disposed through context.subscriptions.
}
