import * as vscode from 'vscode';

export interface MapSettings {
  include: string;
  /** Our excludes plus the enabled `files.exclude` patterns. */
  exclude: string[];
  maxFiles: number;
  expandAllBelow: number;
}

/** Typed access to the `tracewave.*` settings. */
export function readMapSettings(scope?: vscode.Uri): MapSettings {
  const config = vscode.workspace.getConfiguration('tracewave', scope);
  const filesExclude = vscode.workspace
    .getConfiguration('files', scope)
    .get<Record<string, boolean>>('exclude', {});
  const exclude = [
    ...config.get<string[]>('exclude', []),
    ...Object.entries(filesExclude)
      .filter(([, on]) => on === true)
      .map(([glob]) => glob),
  ];
  return {
    include: config.get<string>('include', '**/*.py'),
    exclude: [...new Set(exclude)],
    maxFiles: Math.max(1, config.get<number>('maxFiles', 2000)),
    expandAllBelow: Math.max(0, config.get<number>('expandAllBelow', 150)),
  };
}

/** One glob for `findFiles`' exclude argument. */
export function excludeGlob(exclude: readonly string[]): string | undefined {
  if (exclude.length === 0) return undefined;
  return exclude.length === 1 ? exclude[0] : `{${exclude.join(',')}}`;
}
