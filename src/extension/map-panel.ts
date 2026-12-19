import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import {
  PROTOCOL_VERSION,
  isWebviewToExt,
  type ExtToWebview,
  type WebviewToExt,
} from '../shared/protocol';
import { log } from './log';

export type MapStatus = 'closed' | 'loading' | 'connected';

/** The single Tracewave map panel: webview HTML (CSP + nonce) and messaging. */
export class MapPanel {
  static readonly viewType = 'tracewave.map';
  private static current: MapPanel | undefined;

  /** Shows the panel, creating it beside the active editor if needed. */
  static show(extensionUri: vscode.Uri): MapPanel {
    if (MapPanel.current) {
      MapPanel.current.panel.reveal();
      return MapPanel.current;
    }
    const panel = vscode.window.createWebviewPanel(
      MapPanel.viewType,
      'Tracewave',
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        localResourceRoots: [webviewRoot(extensionUri)],
      },
    );
    MapPanel.current = new MapPanel(panel, extensionUri);
    return MapPanel.current;
  }

  static get status(): MapStatus {
    if (!MapPanel.current) return 'closed';
    return MapPanel.current.connected ? 'connected' : 'loading';
  }

  static disposeCurrent(): void {
    MapPanel.current?.dispose();
  }

  private connected = false;
  private disposed = false;
  private readonly disposables: vscode.Disposable[] = [];

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
  ) {
    panel.webview.html = renderHtml(panel.webview, extensionUri);
    this.disposables.push(
      panel.onDidDispose(() => this.dispose()),
      panel.webview.onDidReceiveMessage((message: unknown) => this.onMessage(message)),
    );
  }

  post(message: ExtToWebview): Thenable<boolean> {
    return this.panel.webview.postMessage(message);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (MapPanel.current === this) MapPanel.current = undefined;
    for (const d of this.disposables.splice(0)) d.dispose();
    this.panel.dispose();
  }

  private onMessage(raw: unknown): void {
    if (!isWebviewToExt(raw)) {
      log.warn(`Ignoring malformed webview message: ${JSON.stringify(raw)}`);
      return;
    }
    const message: WebviewToExt = raw;
    switch (message.type) {
      case 'ready':
        // Sent on every webview (re)load, e.g. after the panel was hidden and shown again.
        if (message.protocol !== PROTOCOL_VERSION) {
          log.warn(`Webview protocol ${message.protocol} != extension ${PROTOCOL_VERSION}`);
        }
        this.connected = true;
        void this.post({ type: 'init', protocol: PROTOCOL_VERSION, settings: {} });
        break;
      case 'log':
        log[message.level](`[webview] ${message.msg}`);
        break;
    }
  }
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
