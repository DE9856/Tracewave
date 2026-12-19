// Messages between the extension and the webview. Imported by both bundles: no vscode, no DOM.
// Change both sides together; bump PROTOCOL_VERSION on breaking changes. Full table: PLAN.md §4.

export const PROTOCOL_VERSION = 1;

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

// ---- extension → webview ----

export interface InitMessage {
  type: 'init';
  protocol: number;
  settings: Record<string, unknown>;
}

export type ExtToWebview = InitMessage;

// ---- webview → extension ----

export interface ReadyMessage {
  type: 'ready';
  protocol: number;
}

export interface LogMessage {
  type: 'log';
  level: LogLevel;
  msg: string;
}

export type WebviewToExt = ReadyMessage | LogMessage;

// ---- guards ----

const LOG_LEVELS: ReadonlySet<string> = new Set<LogLevel>(['debug', 'info', 'warn', 'error']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isExtToWebview(value: unknown): value is ExtToWebview {
  if (!isRecord(value)) return false;
  switch (value['type']) {
    case 'init':
      return typeof value['protocol'] === 'number' && isRecord(value['settings']);
    default:
      return false;
  }
}

export function isWebviewToExt(value: unknown): value is WebviewToExt {
  if (!isRecord(value)) return false;
  switch (value['type']) {
    case 'ready':
      return typeof value['protocol'] === 'number';
    case 'log':
      return (
        typeof value['level'] === 'string' &&
        LOG_LEVELS.has(value['level']) &&
        typeof value['msg'] === 'string'
      );
    default:
      return false;
  }
}
