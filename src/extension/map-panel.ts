import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { isWebviewToExt, type ExtToWebview, type WebviewToExt } from '../shared/protocol';
import { log } from './log';

/** A webview panel showing the map: HTML with CSP + nonce, typed messaging. No map logic. */
export class MapPanel {
  static readonly viewType = 'tracewave.map';

  /** Creates a new panel beside the active editor. */
  static create(extensionUri: vscode.Uri, onMessage: (m: WebviewToExt) => void): MapPanel {
    const panel = vscode.window.createWebviewPanel(
      MapPanel.viewType,
      'Tracewave',
      vscode.ViewColumn.Beside,
      webviewOptions(extensionUri),
    );
    return new MapPanel(panel, extensionUri, onMessage);
  }

  /** Adopts a panel VS Code restored after a reload (WebviewPanelSerializer). */
  static revive(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    onMessage: (m: WebviewToExt) => void,
  ): MapPanel {
    panel.webview.options = webviewOptions(extensionUri);
    return new MapPanel(panel, extensionUri, onMessage);
  }

  private disposed = false;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly disposeListeners: (() => void)[] = [];

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    onMessage: (m: WebviewToExt) => void,
  ) {
    panel.webview.html = renderHtml(panel.webview, extensionUri);
    this.disposables.push(
      panel.onDidDispose(() => this.dispose()),
      panel.webview.onDidReceiveMessage((raw: unknown) => {
        if (isWebviewToExt(raw)) onMessage(raw);
        else log.warn(`Ignoring malformed webview message: ${JSON.stringify(raw)}`);
      }),
    );
  }

  get viewColumn(): vscode.ViewColumn | undefined {
    return this.panel.viewColumn;
  }

  reveal(): void {
    this.panel.reveal();
  }

  post(message: ExtToWebview): void {
    if (!this.disposed) void this.panel.webview.postMessage(message);
  }

  onDidDispose(listener: () => void): void {
    this.disposeListeners.push(listener);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const d of this.disposables.splice(0)) d.dispose();
    this.panel.dispose();
    for (const listener of this.disposeListeners.splice(0)) listener();
  }
}

function webviewOptions(
  extensionUri: vscode.Uri,
): vscode.WebviewOptions & vscode.WebviewPanelOptions {
  return { enableScripts: true, localResourceRoots: [webviewRoot(extensionUri)] };
}

function webviewRoot(extensionUri: vscode.Uri): vscode.Uri {
  return vscode.Uri.joinPath(extensionUri, 'dist', 'webview');
}

function renderHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = randomBytes(16).toString('base64');
  const root = webviewRoot(extensionUri);
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(root, 'main.js'));
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(root, 'main.css'));
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src ${webview.cspSource}`,
    `img-src ${webview.cspSource} data:`,
    `font-src ${webview.cspSource}`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${styleUri.toString()}">
  <title>Tracewave</title>
</head>
<body>
  <div id="app"></div>
  <script nonce="${nonce}" src="${scriptUri.toString()}"></script>
</body>
</html>`;
}
