<script lang="ts">
  import { formatSeconds } from '../../shared/activity-view';
  import type { ThreadInfo } from '../graph/controller';

  let {
    threads,
    heat,
    heatMax,
    slowest,
    byTime,
    errors,
    open,
    ontoggle,
  }: {
    threads: ThreadInfo[];
    heat: boolean;
    heatMax: number;
    /** Most own time of any function (seconds), for the time scale. */
    slowest: number;
    /** The heatmap shows own time instead of calls. */
    byTime: boolean;
    errors: number;
    open: boolean;
    ontoggle: () => void;
  } = $props();
</script>

<aside class="legend" class:open aria-label="Legend">
  <button
    type="button"
    class="toggle"
    aria-expanded={open}
    onclick={ontoggle}
    title={open ? 'Hide the legend' : 'Show the legend'}
  >
    Legend <span aria-hidden="true">{open ? '▾' : '▸'}</span>
  </button>
  {#if open}
    <ul class="keys">
      <li><span class="mark active" aria-hidden="true"></span>running now</li>
      <li><span class="mark ring" aria-hidden="true"></span>on the call stack</li>
      <li><span class="mark trace" aria-hidden="true"></span>path being run</li>
      <li><span class="mark fade" aria-hidden="true"></span>ran recently</li>
      <li><span class="mark stuck" aria-hidden="true"></span>stuck? / looping? (no progress)</li>
      <li class:dim={errors === 0}>
        <span class="mark error" aria-hidden="true"></span>raised an exception
      </li>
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
        <span class="ramp" aria-hidden="true"></span>
        <span class="range">
          {#if byTime}
            {#if slowest > 0}own time, up to {formatSeconds(slowest)}{:else}no timings yet{/if}
          {:else if heatMax > 0}1–{heatMax.toLocaleString()} calls{:else}nothing ran yet{/if}
        </span>
      </div>
    {/if}
  {/if}
</aside>

<style>
  .legend {
    position: absolute;
    left: 8px;
    bottom: 8px;
    z-index: 3;
    max-width: 15rem;
    font-family: var(--tw-mono);
    font-size: 10px;
    color: var(--tw-dim);
  }

  .legend.open {
    padding: 6px 9px 8px;
    background: color-mix(in srgb, var(--tw-bg) 92%, transparent);
    /* Corner brackets, no full border. */
    background-image:
      linear-gradient(var(--tw-border), var(--tw-border)),
      linear-gradient(var(--tw-border), var(--tw-border)),
      linear-gradient(var(--tw-border), var(--tw-border)),
      linear-gradient(var(--tw-border), var(--tw-border)),
      linear-gradient(var(--tw-border), var(--tw-border)),
      linear-gradient(var(--tw-border), var(--tw-border)),
      linear-gradient(var(--tw-border), var(--tw-border)),
      linear-gradient(var(--tw-border), var(--tw-border));
    background-repeat: no-repeat;
    background-size:
      8px 1px,
      1px 8px,
      8px 1px,
      1px 8px,
      8px 1px,
      1px 8px,
      8px 1px,
      1px 8px;
    background-position:
      0 0,
      0 0,
      100% 0,
      100% 0,
      0 100%,
      0 100%,
      100% 100%,
      100% 100%;
    background-color: color-mix(in srgb, var(--tw-bg) 90%, transparent);
  }

  .toggle {
    padding: 2px 6px;
    border: 1px solid var(--tw-line);
    background: var(--tw-bg);
    color: var(--tw-dim);
    font-family: var(--tw-head);
    font-weight: 600;
    font-size: 11px;
    letter-spacing: 0.04em;
    cursor: pointer;
  }

  .open .toggle {
    padding: 0;
    border: none;
    background: none;
  }

  .toggle:hover {
    color: var(--tw-text);
  }

  .toggle:focus-visible {
    outline: 1px solid var(--vscode-focusBorder, var(--tw-path));
  }

  ul {
    margin: 5px 0 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    align-items: center;
    gap: 7px;
    line-height: 1.75;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  li.dim {
    opacity: 0.6;
  }

  .threads,
  .heat {
    margin-top: 4px;
    padding-top: 4px;
    border-top: 1px solid var(--tw-line);
  }

  .threads li {
    color: var(--tw-text);
  }

  .mark,
  .swatch {
    flex: none;
    width: 14px;
    height: 8px;
    clip-path: polygon(3px 0, 100% 0, 100% calc(100% - 3px), calc(100% - 3px) 100%, 0 100%, 0 3px);
  }

  .mark.active {
    background: var(--tw-text);
    box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--tw-path) 60%, var(--tw-bg));
  }

  .mark.ring {
    background: var(--tw-path);
    box-shadow:
      inset 0 0 0 1.5px var(--tw-path),
      inset 0 0 0 8px var(--tw-bg);
  }

  .mark.trace {
    height: 2px;
    clip-path: none;
    background: var(--tw-path);
  }

  .mark.fade {
    background: linear-gradient(to right, var(--tw-path), #2f6b4a, #4a515c);
  }

  .mark.stuck {
    clip-path: none;
    border: 1.5px dashed var(--tw-warn);
  }

  .mark.error {
    background: var(--tw-error);
  }

  .mark.dashed {
    height: 0;
    clip-path: none;
    border-top: 1.5px dashed var(--tw-dim);
  }

  .heat {
    display: flex;
    align-items: center;
    gap: 7px;
  }

  .ramp {
    width: 52px;
    height: 3px;
    background: linear-gradient(to right, #2b3038, #2f6b4a, #3be38b, #eafff2);
  }

  .range {
    font-variant-numeric: tabular-nums;
  }
</style>
