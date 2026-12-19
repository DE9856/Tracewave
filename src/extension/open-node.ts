import * as vscode from 'vscode';
import type { MapNode } from '../shared/model';
import { log } from './log';

/**
 * Opens a node's file with its first line selected and centred. Files are workspace-relative and
 * resolved against the first workspace folder. Avoids the map panel's column when it can.
 */
export async function openNode(node: MapNode, panelColumn?: vscode.ViewColumn): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    void vscode.window.showWarningMessage('Tracewave: open a folder to jump to code.');
    return;
  }
  const uri = vscode.Uri.joinPath(folder.uri, ...node.file.split('/'));
  try {
    const document = await vscode.workspace.openTextDocument(uri);
    const line = Math.min(Math.max(node.range?.[0] ?? 0, 0), document.lineCount - 1);
    const selection = document.lineAt(line).range;
    const viewColumn =
      panelColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Two : vscode.ViewColumn.One;
    const editor = await vscode.window.showTextDocument(document, { viewColumn, selection });
    editor.revealRange(selection, vscode.TextEditorRevealType.InCenter);
  } catch (error) {
    log.warn(`open ${uri.toString()}: ${String(error)}`);
    void vscode.window.showWarningMessage(`Tracewave: can't open ${node.file}.`);
  }
}
