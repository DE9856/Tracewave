<script lang="ts">
  import type { RunMode } from '../../shared/protocol';
  import type { MapStats, ViewOptions } from '../graph/controller';

  let {
    mode,
    label,
    stats,
    busy,
    fps,
    connection,
    view,
    folders,
    canReplay,
    onfit,
    onrelayout,
    onexpand,
    oncollapse,
    onview,
    onreplay,
  }: {
    mode: RunMode;
    label: string;
    stats: MapStats;
    busy: boolean;
    fps: number | undefined;
    connection: string;
    view: ViewOptions;
    folders: string[];
    canReplay: boolean;
    onfit: () => void;
    onrelayout: () => void;
    onexpand: () => void;
    oncollapse: () => void;
    onview: (change: Partial<ViewOptions>) => void;
    onreplay: () => void;
  } = $props();

  const ALL = '\u0000all';
  const folderLabel = (folder: string): string => (folder === '' ? '(root files)' : `${folder}/`);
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

  <div class="group" role="group" aria-label="View">
    <button
      type="button"
      aria-pressed={view.heat}
      onclick={() => onview({ heat: !view.heat })}
      title="Tint functions by how often they were called in the current or last run"
    >
      Heatmap
    </button>
    <button
      type="button"
      aria-pressed={view.ranOnly}
      onclick={() => onview({ ranOnly: !view.ranOnly })}
      title="Show only the functions that ran in the current or last run"
    >
      Only what ran
    </button>
    {#if folders.length > 1}
      <select
        aria-label="Folder"
        title="Show only the files in one folder"
        value={view.folder !== undefined && folders.includes(view.folder) ? view.folder : ALL}
        onchange={(e) => {
          const value = e.currentTarget.value;
          onview({ folder: value === ALL ? undefined : value });
        }}
      >
        <option value={ALL}>All folders</option>
        {#each folders as folder (folder)}
          <option value={folder}>{folderLabel(folder)}</option>
        {/each}
      </select>
    {/if}
    {#if canReplay}
      <button type="button" onclick={onreplay} title="Replay the last run on its map">
        Replay last run
      </button>
    {/if}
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
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem 0.75rem;
    padding: 0.35rem 0.6rem;
    border-bottom: 1px solid var(--vscode-panel-border, transparent);
    background: var(--vscode-sideBar-background, var(--vscode-editor-background));
    font-size: 0.92em;
    white-space: nowrap;
  }

  .group {
    display: flex;
    gap: 0.25rem;
  }

  button,
  select {
    padding: 0.2rem 0.55rem;
    border: 1px solid var(--vscode-button-border, transparent);
    border-radius: 2px;
    color: var(--vscode-button-secondaryForeground);
    background: var(--vscode-button-secondaryBackground);
    font: inherit;
    cursor: pointer;
  }

  select {
    color: var(--vscode-dropdown-foreground);
    background: var(--vscode-dropdown-background);
    border-color: var(--vscode-dropdown-border, transparent);
  }

  button:hover:not(:disabled) {
    background: var(--vscode-button-secondaryHoverBackground);
  }

  button[aria-pressed='true'] {
    color: var(--vscode-button-foreground);
    background: var(--vscode-button-background);
  }

  button[aria-pressed='true']:hover {
    background: var(--vscode-button-hoverBackground);
  }

  button:focus-visible,
  select:focus-visible {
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
  .run[data-mode='debug'],
  .run[data-mode='replay'] {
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
