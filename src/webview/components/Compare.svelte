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

<section class="tw-list" aria-label="Comparison of two runs">
  <header>
    <h2 title={`${before}, then ${after}`}>{before}, then {after}</h2>
    <button type="button" onclick={onclose}>Close</button>
  </header>
  <p>
    {changes.length === 0 ? 'No function changed' : `${changes.length} changed`}, compared by {byTime
      ? 'own time'
      : 'calls'}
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
      <p>and {changes.length - LIMIT} more, marked on the map</p>
    {/if}
  {/if}
</section>

<style>
  .mark {
    flex: none;
    width: 84px;
    font-weight: 600;
  }

  .mark.error {
    color: var(--tw-error);
  }

  .mark.warn {
    color: var(--tw-warn);
  }

  .mark.path {
    color: var(--tw-good);
  }
</style>
