<script lang="ts">
  import { changeMark, formatSeconds } from '../../shared/activity-view';
  import type { CompareChange } from '../../shared/protocol';

  let {
    before,
    after,
    byTime,
    changes,
    describe,
    onpick,
    onclose,
  }: {
    before: string;
    after: string;
    byTime: boolean;
    changes: CompareChange[];
    describe: (id: string) => { name: string; file: string } | undefined;
    onpick: (id: string) => void;
    onclose: () => void;
  } = $props();

  const LIMIT = 40;
  const rows = $derived(
    changes.slice(0, LIMIT).map((change) => {
      const where = describe(change.node);
      return {
        change,
        name: where?.name ?? change.node,
        file: where ? where.file.slice(where.file.lastIndexOf('/') + 1) : '',
        mark: changeMark(change, byTime),
      };
    }),
  );

  /** The earlier name of a renamed or moved function: "parse_line (orders.py)". */
  function was(id: string): string {
    const [file = '', name = id] = id.split('::');
    return `${name} (${file.slice(file.lastIndexOf('/') + 1)})`;
  }

  function detail(c: CompareChange): string {
    const calls = `calls ${c.calls[0].toLocaleString()} → ${c.calls[1].toLocaleString()}`;
    const time = byTime ? `\nown time ${formatSeconds(c.own[0])} → ${formatSeconds(c.own[1])}` : '';
    const errors =
      c.errors[0] + c.errors[1] > 0 ? `\nexceptions ${c.errors[0]} → ${c.errors[1]}` : '';
    const before = c.was === undefined ? '' : `was ${was(c.was)}\n`;
    return `${before}${calls}${time}${errors}\nClick to show it on the map`;
  }
</script>

<section class="compare" aria-label="Comparison of two runs">
  <header>
    <h2 title={`${before} → ${after}`}>
      <span class="runs">{before} → {after}</span>
    </h2>
    <button type="button" class="close" onclick={onclose}>Close</button>
  </header>
  <p class="basis">
    {changes.length === 0 ? 'No function changed' : `${changes.length} changed`}
    · speed by {byTime ? 'own time' : 'calls'}
  </p>
  {#if rows.length > 0}
    <ol>
      {#each rows as row (row.change.node)}
        <li>
          <button type="button" onclick={() => onpick(row.change.node)} title={detail(row.change)}>
            <span class="mark {row.mark.tone}">{row.mark.text}</span>
            <span class="name">{row.name}</span>
            <span class="file">{row.file}</span>
          </button>
        </li>
      {/each}
    </ol>
    {#if changes.length > LIMIT}
      <p class="more">and {changes.length - LIMIT} more, marked on the map</p>
    {/if}
  {/if}
</section>

<style>
  .compare {
    position: absolute;
    top: 8px;
    left: 10px;
    z-index: 4;
    display: flex;
    flex-direction: column;
    width: min(300px, calc(100% - 20px));
    max-height: calc(100% - 60px);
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
    min-width: 0;
    font-family: var(--tw-head);
    font-size: 11px;
    font-weight: 600;
    color: var(--tw-text);
  }

  .runs {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .close {
    border: 1px solid var(--tw-line);
    background: none;
    color: var(--tw-dim);
    font: inherit;
    font-size: 9px;
    padding: 1px 6px;
    cursor: pointer;
  }

  .close:focus-visible,
  li button:focus-visible {
    outline: 1px solid var(--tw-path);
    outline-offset: 1px;
  }

  .basis,
  .more {
    margin: 0;
    padding: 4px 8px;
  }

  ol {
    margin: 0;
    padding: 0 0 3px;
    list-style: none;
    overflow-y: auto;
  }

  li button {
    display: grid;
    grid-template-columns: 74px 1fr auto;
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

  .mark {
    font-weight: 600;
    white-space: nowrap;
  }

  .mark.error {
    color: var(--tw-error);
  }

  .mark.warn {
    color: var(--tw-warn);
  }

  .mark.path {
    color: var(--tw-path);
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
</style>
