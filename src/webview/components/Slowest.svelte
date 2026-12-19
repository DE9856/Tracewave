<script lang="ts">
  import { formatSeconds } from '../../shared/activity-view';
  import type { TimedNode } from '../graph/controller';

  let {
    items,
    byTime,
    onpick,
    onbytime,
    onclose,
  }: {
    /** Slowest first, by own time. */
    items: TimedNode[];
    /** The heatmap shows own time. */
    byTime: boolean;
    onpick: (item: TimedNode) => void;
    onbytime: (on: boolean) => void;
    onclose: () => void;
  } = $props();

  const most = $derived(items[0]?.own ?? 0);
  const base = (file: string): string => file.slice(file.lastIndexOf('/') + 1);
</script>

<section class="slowest" aria-label="Slowest functions">
  <header>
    <h2>Slowest <span>own time</span></h2>
    <button
      type="button"
      class="mode"
      aria-pressed={byTime}
      onclick={() => onbytime(!byTime)}
      title="Shade the heatmap and chip counters by own time instead of calls"
    >
      Heatmap by time
    </button>
    <button type="button" class="close" aria-label="Close" onclick={onclose}>×</button>
  </header>
  {#if items.length === 0}
    <p class="empty">No timings yet. Run a file with Run with Live Map to time its functions.</p>
  {:else}
    <ol>
      {#each items as item (item.id)}
        <li>
          <button
            type="button"
            onclick={() => onpick(item)}
            title={`${item.name} (${item.file})\n${formatSeconds(item.own)} own · ${formatSeconds(item.total)} total · ${item.calls.toLocaleString()} calls\nClick to show it on the map`}
          >
            <span class="bar" style:width="{most > 0 ? (item.own / most) * 100 : 0}%"></span>
            <span class="name">{item.name}</span>
            <span class="file">{base(item.file)}</span>
            <span class="time">{formatSeconds(item.own)}</span>
          </button>
        </li>
      {/each}
    </ol>
  {/if}
</section>

<style>
  .slowest {
    position: absolute;
    top: 8px;
    left: 10px;
    z-index: 4;
    width: min(280px, calc(100% - 20px));
    border: 1px solid var(--tw-line);
    background: color-mix(in srgb, var(--tw-bar) 96%, transparent);
    font-family: var(--tw-mono);
    font-size: 10px;
    color: var(--tw-dim);
  }

  header {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px 4px 8px;
    border-bottom: 1px solid var(--tw-line);
  }

  h2 {
    margin: 0;
    flex: 1;
    font-family: var(--tw-head);
    font-size: 11px;
    font-weight: 600;
    color: var(--tw-text);
  }

  h2 span {
    margin-left: 4px;
    font-family: var(--tw-mono);
    font-weight: 400;
    font-size: 9px;
    color: var(--tw-dim);
  }

  header button {
    border: 1px solid var(--tw-line);
    background: none;
    color: var(--tw-dim);
    font: inherit;
    font-size: 9px;
    padding: 1px 5px;
    cursor: pointer;
  }

  .mode[aria-pressed='true'] {
    border-color: var(--tw-path);
    color: var(--tw-path);
  }

  .close {
    border: none;
    font-size: 13px;
    line-height: 1;
  }

  header button:focus-visible,
  li button:focus-visible {
    outline: 1px solid var(--tw-path);
    outline-offset: 1px;
  }

  ol {
    margin: 0;
    padding: 3px 0;
    list-style: none;
  }

  li button {
    position: relative;
    display: grid;
    grid-template-columns: 1fr auto auto;
    gap: 8px;
    width: 100%;
    padding: 3px 8px;
    border: none;
    background: none;
    font: inherit;
    text-align: left;
    color: var(--tw-dim);
    cursor: pointer;
  }

  li button:hover {
    background: color-mix(in srgb, var(--tw-path) 8%, transparent);
  }

  /* How this function's own time compares with the slowest one. */
  .bar {
    position: absolute;
    left: 0;
    bottom: 0;
    height: 2px;
    background: var(--tw-warn);
    opacity: 0.7;
  }

  .name {
    color: var(--tw-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .file {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 90px;
  }

  .time {
    color: var(--tw-warn);
    font-variant-numeric: tabular-nums;
  }

  .empty {
    margin: 0;
    padding: 6px 8px 8px;
  }
</style>
