<script lang="ts">
  import { formatSeconds } from '../../shared/activity-view';
  import type { TimedNode } from '../graph/controller';

  let {
    items,
    onpick,
    onclose,
  }: {
    /** Slowest first, by own time. */
    items: TimedNode[];
    onpick: (item: TimedNode) => void;
    onclose: () => void;
  } = $props();

  const most = $derived(items[0]?.own ?? 0);
  const base = (file: string): string => file.slice(file.lastIndexOf('/') + 1);
</script>

<section class="tw-list" aria-label="Slowest functions">
  <header>
    <h2>Slowest functions</h2>
    <button type="button" onclick={onclose}>Close</button>
  </header>
  {#if items.length === 0}
    <p>No timings yet. Run a file with Run with Live Map to time its functions.</p>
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
  li button {
    position: relative;
  }

  /* How this function's own time compares with the slowest one. */
  .bar {
    position: absolute;
    left: 8px;
    bottom: 1px;
    max-width: calc(100% - 16px);
    height: 2px;
    background: var(--tw-warn);
  }

  .time {
    color: var(--tw-text);
    font-variant-numeric: tabular-nums;
  }
</style>
