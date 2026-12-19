<script lang="ts">
  import { formatSeconds } from '../../shared/activity-view';
  import type { HoverInfo } from '../graph/controller';

  let { info, width, height }: { info: HoverInfo; width: number; height: number } = $props();

  const W = 220;
  // Right of the node if it fits, else left; never off the panel.
  const left = $derived(
    info.box.x2 + 12 + W <= width ? info.box.x2 + 12 : Math.max(6, info.box.x1 - 12 - W),
  );
  const tall = $derived((info.exception ? 130 : 74) + (info.time ? 14 : 0));
  const top = $derived(Math.min(Math.max(6, info.box.y1 - 4), Math.max(6, height - tall)));
</script>

<div class="tip" style:left="{left}px" style:top="{top}px" role="tooltip">
  <p class="name">{info.name}</p>
  <p class="file">{info.file}</p>
  <p class="nums">
    {#if info.calls > 0}
      <span>{info.calls.toLocaleString()} {info.calls === 1 ? 'call' : 'calls'}</span>
    {:else}
      <span>not called in this run</span>
    {/if}
    {#if info.errors > 0}
      <span class="err">
        {info.errors.toLocaleString()}
        {info.errors === 1 ? 'exception' : 'exceptions'}
      </span>
    {/if}
  </p>
  {#if info.time && info.time.total > 0}
    <p class="times">
      {formatSeconds(info.time.total)} total · {formatSeconds(info.time.own)} own
    </p>
  {/if}
  {#if info.exception}
    <p class="exc">
      <span class="type">{info.exception.type}</span>{info.exception.message
        ? `: ${info.exception.message}`
        : ''}
    </p>
  {/if}
  <p class="hint">
    {info.kind === 'file' ? 'Double-click to expand or collapse' : 'Click to open'}
  </p>
</div>

<style>
  .tip {
    position: absolute;
    z-index: 4;
    width: 220px;
    padding: 6px 9px 7px;
    border-left: 2px solid var(--tw-path);
    background: color-mix(in srgb, var(--tw-bar) 96%, transparent);
    box-shadow: 0 0 0 1px var(--tw-line);
    font-family: var(--tw-mono);
    font-size: 10px;
    color: var(--tw-dim);
    pointer-events: none;
  }

  p {
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .name {
    font-family: var(--tw-head);
    font-weight: 600;
    font-size: 12px;
    color: var(--tw-text);
  }

  .file {
    margin-bottom: 3px;
  }

  .nums {
    display: flex;
    gap: 10px;
    color: var(--tw-text);
  }

  .times {
    color: var(--tw-text);
  }

  .err {
    color: var(--tw-error);
  }

  /* The exception message wraps: it is the one thing worth reading in full. */
  .exc {
    margin-top: 3px;
    padding-left: 6px;
    border-left: 1px solid var(--tw-error);
    color: var(--tw-text);
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 4;
    line-clamp: 4;
    -webkit-box-orient: vertical;
    overflow-wrap: anywhere;
  }

  .type {
    color: var(--tw-error);
    font-weight: 600;
  }

  .hint {
    margin-top: 3px;
    font-size: 9px;
  }
</style>
