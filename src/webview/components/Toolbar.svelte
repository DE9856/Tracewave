<script lang="ts">
  import type { RunMode } from '../../shared/protocol';
  import type { MapStats } from '../graph/controller';

  let {
    mode,
    label,
    stats,
    busy,
    fps,
    connection,
    onfit,
    onrelayout,
    onexpand,
    oncollapse,
  }: {
    mode: RunMode;
    label: string;
    stats: MapStats;
    busy: boolean;
    fps: number | undefined;
    connection: string;
    onfit: () => void;
    onrelayout: () => void;
    onexpand: () => void;
    oncollapse: () => void;
  } = $props();
</script>

<header class="toolbar">
  <div class="group">
    <button type="button" onclick={onfit} title="Fit the whole map in view">Fit</button>
    <button type="button" onclick={onrelayout} title="Lay the map out again" disabled={busy}>
      Re-layout
    </button>
    <button type="button" onclick={onexpand} title="Show the functions of every file">
      Expand all
    </button>
    <button type="button" onclick={oncollapse} title="Show files only">Collapse all</button>
  </div>

  <p class="stats">
    {stats.files} files · {stats.functions} functions shown · {stats.edges} edges
    {#if busy}<span class="busy">· laying out…</span>{/if}
  </p>

  <p class="run" data-mode={mode}>
    {#if mode !== 'idle'}<span class="dot" aria-hidden="true"></span>{/if}
    {label || 'idle'}
    {#if fps !== undefined}<span class="fps" title="Map renders per second">{fps} fps</span>{/if}
  </p>
  <p class="connection">{connection}</p>
</header>

<style>
  .toolbar {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.35rem 0.6rem;
    border-bottom: 1px solid var(--vscode-panel-border, transparent);
    background: var(--vscode-sideBar-background, var(--vscode-editor-background));
    font-size: 0.92em;
    white-space: nowrap;
    overflow: hidden;
  }

  .group {
    display: flex;
    gap: 0.25rem;
  }

  button {
    padding: 0.2rem 0.55rem;
    border: 1px solid var(--vscode-button-border, transparent);
    border-radius: 2px;
    color: var(--vscode-button-secondaryForeground);
    background: var(--vscode-button-secondaryBackground);
    font: inherit;
    cursor: pointer;
  }

  button:hover:not(:disabled) {
    background: var(--vscode-button-secondaryHoverBackground);
  }

  button:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: 1px;
  }

  button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  p {
    margin: 0;
  }

  .stats {
    color: var(--vscode-descriptionForeground);
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .run {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 0.35rem;
    color: var(--vscode-descriptionForeground);
  }

  .run[data-mode='demo'],
  .run[data-mode='live'],
  .run[data-mode='debug'] {
    color: var(--vscode-foreground);
  }

  .dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    background: var(--vscode-charts-orange, #f2a33a);
  }

  .fps {
    font-family: var(--vscode-editor-font-family);
    font-size: 0.85em;
    color: var(--vscode-descriptionForeground);
  }

  .connection {
    font-family: var(--vscode-editor-font-family);
    font-size: 0.85em;
    color: var(--vscode-descriptionForeground);
  }
</style>
