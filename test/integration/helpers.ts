import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { TracewaveTestApi } from '../../src/extension';

export async function waitFor(condition: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Condition not met within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export async function activate(): Promise<TracewaveTestApi> {
  const extension = vscode.extensions.all.find(
    (e) => (e.packageJSON as { name?: string }).name === 'tracewave',
  ) as vscode.Extension<TracewaveTestApi> | undefined;
  assert.ok(extension, 'Tracewave extension not found');
  return extension.activate();
}
