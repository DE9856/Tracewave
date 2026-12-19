import * as vscode from 'vscode';

/** Highlights one line (the running line in live mode) in every editor showing its file. */
export class LineHighlighter implements vscode.Disposable {
  private readonly decoration = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('editor.stackFrameHighlightBackground'),
    overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.infoForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Full,
  });
  private readonly subscription: vscode.Disposable;
  private current: { uri: vscode.Uri; line: number } | undefined;

  constructor() {
    this.subscription = vscode.window.onDidChangeVisibleTextEditors(() => this.apply());
  }

  set(uri: vscode.Uri, line: number): void {
    if (
      this.current &&
      this.current.line === line &&
      this.current.uri.toString() === uri.toString()
    ) {
      return;
    }
    this.current = { uri, line };
    this.apply();
  }

  clear(): void {
    if (!this.current) return;
    this.current = undefined;
    this.apply();
  }

  dispose(): void {
    this.subscription.dispose();
    this.decoration.dispose();
  }

  private apply(): void {
    const target = this.current;
    for (const editor of vscode.window.visibleTextEditors) {
      const match =
        target !== undefined &&
        editor.document.uri.toString() === target.uri.toString() &&
        target.line < editor.document.lineCount;
      editor.setDecorations(
        this.decoration,
        match ? [new vscode.Range(target.line, 0, target.line, 0)] : [],
      );
    }
  }
}
