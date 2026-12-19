<script lang="ts">
  import type { ThreadInfo } from '../graph/controller';

  let {
    threads,
    heat,
    heatMax,
    open,
    ontoggle,
  }: {
    threads: ThreadInfo[];
    heat: boolean;
    heatMax: number;
    open: boolean;
    ontoggle: () => void;
  } = $props();
</script>

<aside class="legend" aria-label="Legend">
  <button
    type="button"
    class="toggle"
    aria-expanded={open}
    onclick={ontoggle}
    title={open ? 'Hide the legend' : 'Show the legend'}
  >
    Legend
  </button>
  {#if open}
    <ul class="keys">
      <li><span class="mark active" aria-hidden="true"></span>running now</li>
      <li><span class="mark ring" aria-hidden="true"></span>on the call stack</li>
      <li><span class="mark fade" aria-hidden="true"></span>ran recently (fades)</li>
      <li><span class="mark dashed" aria-hidden="true"></span>call seen only at runtime</li>
    </ul>
    {#if threads.length > 1}
      <ul class="threads" aria-label="Threads">
        {#each threads as t (t.thread)}
          <li>
            <span class="swatch" style:background={t.colour} aria-hidden="true"></span>{t.name}
          </li>
        {/each}
      </ul>
    {/if}
    {#if heat}
      <div class="heat">
        <span>calls</span>
        <span class="ramp" aria-hidden="true"></span>
        <span class="range">
          {#if heatMax > 0}1 – {heatMax.toLocaleString()}{:else}nothing ran yet{/if}
        </span>
      </div>
    {/if}
  {/if}
</aside>

<style>
  .legend {
    position: absolute;
    left: 0.5rem;
    bottom: 0.5rem;
    max-width: 16rem;
    padding: 0.3rem 0.5rem;
    border: 1px solid var(--vscode-widget-border, transparent);
    border-radius: 3px;
    background: var(--vscode-editorWidget-background);
    color: var(--vscode-editorWidget-foreground, var(--vscode-foreground));
    font-size: 0.85em;
    box-shadow: 0 0 6px var(--vscode-widget-shadow, transparent);
  }

  .toggle {
    padding: 0;
    border: none;
    background: none;
    color: var(--vscode-descriptionForeground);
    font: inherit;
    cursor: pointer;
  }

  .toggle:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
  }

  ul {
    margin: 0.3rem 0 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    line-height: 1.5;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .threads {
    padding-top: 0.25rem;
    border-top: 1px solid var(--vscode-widget-border, transparent);
  }

  .mark,
  .swatch {
    flex: none;
    width: 0.9rem;
    height: 0.6rem;
    border-radius: 2px;
  }

  .mark.active {
    background: color-mix(in srgb, var(--vscode-charts-orange, #f2a33a) 35%, transparent);
    border: 2px solid var(--vscode-charts-orange, #f2a33a);
    box-shadow: 0 0 4px var(--vscode-charts-orange, #f2a33a);
  }

  .mark.ring {
    border: 1.5px solid var(--vscode-charts-orange, #f2a33a);
  }

  .mark.fade {
    border: 1px solid color-mix(in srgb, var(--vscode-charts-orange, #f2a33a) 45%, transparent);
    box-shadow: 0 0 4px color-mix(in srgb, var(--vscode-charts-orange, #f2a33a) 45%, transparent);
  }

  .mark.dashed {
    height: 0;
    border-top: 2px dashed var(--vscode-descriptionForeground);
    border-radius: 0;
  }

  .heat {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin-top: 0.3rem;
    padding-top: 0.25rem;
    border-top: 1px solid var(--vscode-widget-border, transparent);
  }

  .ramp {
    width: 4rem;
    height: 0.6rem;
    border-radius: 2px;
    background: linear-gradient(
      to right,
      color-mix(in srgb, var(--vscode-charts-red, #f14c4c) 15%, transparent),
      color-mix(in srgb, var(--vscode-charts-red, #f14c4c) 62%, transparent)
    );
  }

  .range {
    color: var(--vscode-descriptionForeground);
    font-variant-numeric: tabular-nums;
  }
</style>
