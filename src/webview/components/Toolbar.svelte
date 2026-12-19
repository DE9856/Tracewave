<script lang="ts">
  import type { RunMode } from '../../shared/protocol';
  import type { MapStats, StuckInfo, ViewOptions } from '../graph/controller';

  let {
    mode,
    paused,
    label,
    stats,
    busy,
    rate,
    history,
    errors,
    stuck,
    connected,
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
    oncompare,
    onopenstuck,
    onsearch,
    searching,
    onslowest,
    slowOpen,
  }: {
    mode: RunMode;
    /** Replay paused. */
    paused: boolean;
    label: string;
    stats: MapStats;
    busy: boolean;
    /** Calls per second right now. */
    rate: number;
    /** Calls per second, one value per second, oldest first. */
    history: number[];
    errors: number;
    /** Threads that look stuck, longest first. */
    stuck: StuckInfo[];
    connected: boolean;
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
    /** Compare two runs (asks which). */
    oncompare: () => void;
    /** Open the stuck code in the editor (at its line when known). */
    onopenstuck: (stall: StuckInfo) => void;
    /** Show or hide the search box. */
    onsearch: () => void;
    searching: boolean;
    /** Show or hide the slowest-functions panel. */
    onslowest: () => void;
    slowOpen: boolean;
  } = $props();

  /** "app.py:42": where the stuck code is, file name only (the tooltip has the path). */
  const where = (s: StuckInfo): string => {
    const name = s.file.slice(s.file.lastIndexOf('/') + 1);
    return s.line === undefined ? name : `${name}:${s.line + 1}`;
  };

  const ALL = '\u0000all';
  const folderLabel = (folder: string): string => (folder === '' ? '(root files)' : `${folder}/`);

  const state = $derived(
    mode === 'idle'
      ? 'Idle'
      : mode === 'debug'
        ? 'Paused'
        : mode === 'replay'
          ? paused
            ? 'Paused'
            : 'Replay'
          : 'Running',
  );

  const live = $derived(mode === 'live' || mode === 'demo' || (mode === 'replay' && !paused));

  function compact(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 10_000) return `${Math.round(n / 1000)}k`;
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(Math.round(n));
  }

  // Sparkline of calls per second, scaled to its own peak.
  const spark = $derived.by(() => {
    const values = history.length > 1 ? history : [0, 0];
    const max = Math.max(1, ...values);
    const step = 48 / (values.length - 1);
    return values
      .map((v, i) => `${(i * step).toFixed(1)},${(13 - (v / max) * 11).toFixed(1)}`)
      .join(' ');
  });
</script>

<header class="bar">
  <div class="readout" data-state={state.toLowerCase()} aria-live="polite">
    <span class="led" class:live aria-hidden="true"></span>
    <span class="state">{state}</span>
    {#if label && mode !== 'idle'}<span class="label" title={label}>{label}</span>{/if}
    {#if mode !== 'idle'}
      <span class="rate" title="Function calls per second">{compact(rate)}/s</span>
      <svg class="spark" viewBox="0 0 48 14" aria-hidden="true">
        <polyline points={spark} />
      </svg>
    {/if}
    {#if stuck[0]}
      {@const s = stuck[0]}
      {@const secs = Math.floor(s.ms / 1000)}
      {@const at = s.line === undefined ? s.file : `${s.file}:${s.line + 1}`}
      <button
        type="button"
        class="stuck"
        onclick={() => onopenstuck(s)}
        title={`${
          s.kind === 'loop'
            ? `${s.name} has been looping for ${secs} s, calling only functions it already called: an endless loop, or just a long one?`
            : `${s.name} hasn't returned or called anything for ${secs} s: an endless loop, or waiting on input, a lock or the network?`
        }\n${at}. Click to open it.`}
      >
        {s.kind === 'loop' ? 'looping?' : 'stuck?'}
        {s.name.slice(s.name.lastIndexOf('.') + 1)}
        <span class="where">{where(s)}</span>
        {secs}s
      </button>
    {/if}
    {#if errors > 0}
      <span class="errors" title="Exceptions raised in this run">! {compact(errors)}</span>
    {/if}
  </div>

  <p class="stats" title="Files in the workspace · functions and calls on the map">
    {stats.files} files · {stats.functions} fn · {stats.edges} calls
    {#if busy}<span class="busy">· laying out</span>{/if}
  </p>

  <div class="tools" role="toolbar" aria-label="Map">
    {#if canReplay}
      <button type="button" class="text" onclick={onreplay} title="Replay the last run on its map">
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 3a5 5 0 1 1-4.6 3M3 2.5V6h3.5" />
        </svg>
        <span>Replay</span>
      </button>
    {/if}
    <button
      type="button"
      aria-label="Compare runs"
      onclick={oncompare}
      title="Compare two runs: what started failing, got slower or faster, or ran only in one"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M5 2.5v11M11 2.5v11M2.5 5.5h5M8.5 10.5h5M6 4l1.5 1.5L6 7M10 9l-1.5 1.5L10 12" />
      </svg>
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
    <button
      type="button"
      aria-pressed={searching}
      aria-label="Find a function"
      onclick={onsearch}
      title="Find a function on the map (Ctrl+F)"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="7" cy="7" r="4.2" />
        <path d="M10.2 10.2 13.5 13.5" />
      </svg>
    </button>
    <button
      type="button"
      aria-pressed={slowOpen}
      aria-label="Slowest functions"
      onclick={onslowest}
      title="Slowest functions: where the time went in this run"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8.5" r="5.2" />
        <path d="M8 5.5v3l2 1.5M6.5 1.8h3" />
      </svg>
    </button>
    <button
      type="button"
      aria-pressed={view.heat}
      aria-label="Heatmap"
      onclick={() => onview({ heat: !view.heat })}
      title="Heatmap: shade functions by how often they were called"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3 13V9M6.5 13V5M10 13V7.5M13.5 13V3" />
      </svg>
    </button>
    <button
      type="button"
      aria-pressed={view.ranOnly}
      aria-label="Only what ran"
      onclick={() => onview({ ranOnly: !view.ranOnly })}
      title="Only what ran: hide functions that did not run in this run"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2.5 3.5h11L9.5 8.5v4l-3 1.5V8.5z" />
      </svg>
    </button>
    <span class="sep" aria-hidden="true"></span>
    <button type="button" aria-label="Expand all" onclick={onexpand} title="Expand all files">
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2.5 2.5h11v11h-11zM8 5.5v5M5.5 8h5" />
      </svg>
    </button>
    <button type="button" aria-label="Collapse all" onclick={oncollapse} title="Collapse all files">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 2.5h11v11h-11zM5.5 8h5" /></svg>
    </button>
    <button
      type="button"
      aria-label="Lay out again"
      onclick={onrelayout}
      title="Lay the map out again"
      disabled={busy}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2.5 3h4v4h-4zM9.5 9h4v4h-4zM6.5 5h3.5v4" />
      </svg>
    </button>
    <button type="button" aria-label="Fit" onclick={onfit} title="Fit the whole map in view">
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
      </svg>
    </button>
    <span class="link" class:ok={connected} title={connection} aria-label={connection} role="img"
    ></span>
  </div>
</header>

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 30px;
    padding: 0 6px 0 10px;
    border-bottom: 1px solid var(--tw-line);
    background: var(--tw-bar);
    color: var(--tw-dim);
    font-family: var(--tw-mono);
    font-size: 10.5px;
    white-space: nowrap;
  }

  p {
    margin: 0;
  }

  .readout {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .led {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--tw-dim);
  }

  .led.live {
    background: var(--tw-path);
    box-shadow: 0 0 6px var(--tw-path);
    animation: blink 1.6s ease-in-out infinite;
  }

  [data-state='paused'] .led {
    background: var(--tw-amber);
  }

  .state {
    font-family: var(--tw-head);
    font-weight: 600;
    font-size: 12px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--tw-text);
  }

  [data-state='idle'] .state {
    color: var(--tw-dim);
  }

  .label {
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 14rem;
    color: var(--tw-text);
    opacity: 0.8;
  }

  .rate {
    font-variant-numeric: tabular-nums;
    color: var(--tw-text);
  }

  .spark {
    width: 48px;
    height: 14px;
    flex: none;
  }

  .spark polyline {
    fill: none;
    stroke: var(--tw-path);
    stroke-width: 1.2;
    stroke-linejoin: round;
  }

  .errors {
    padding: 0 5px;
    border: 1px solid var(--tw-error);
    color: var(--tw-error);
    font-weight: 600;
  }

  .stuck {
    padding: 0 5px;
    border: 1px dashed var(--tw-warn);
    background: none;
    color: var(--tw-warn);
    font: inherit;
    font-weight: 600;
    max-width: 18rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
  }

  .stuck:hover {
    background: color-mix(in srgb, var(--tw-warn) 14%, transparent);
  }

  .stuck:focus-visible {
    outline: 1px solid var(--tw-warn);
    outline-offset: 1px;
  }

  .stuck .where {
    font-weight: 400;
    opacity: 0.85;
  }

  .stats {
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }

  .tools {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-left: auto;
  }

  button,
  select {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 22px;
    min-width: 24px;
    justify-content: center;
    padding: 0 4px;
    border: 1px solid transparent;
    border-radius: 0;
    background: none;
    color: var(--tw-dim);
    font: inherit;
    cursor: pointer;
  }

  select {
    max-width: 9rem;
    padding: 0 2px;
    border-color: var(--tw-line);
    background: var(--tw-bg);
    color: var(--tw-dim);
  }

  select:hover {
    color: var(--tw-text);
  }

  button svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.3;
    stroke-linecap: square;
  }

  button:hover:not(:disabled) {
    color: var(--tw-text);
    border-color: var(--tw-line);
  }

  button[aria-pressed='true'] {
    color: var(--tw-path);
    border-color: color-mix(in srgb, var(--tw-path) 45%, transparent);
    background: color-mix(in srgb, var(--tw-path) 10%, transparent);
  }

  button.text {
    color: var(--tw-text);
    border-color: var(--tw-line);
    padding: 0 7px 0 5px;
  }

  button:focus-visible,
  select:focus-visible {
    outline: 1px solid var(--vscode-focusBorder, var(--tw-path));
    outline-offset: 0;
  }

  button:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .sep {
    width: 1px;
    height: 14px;
    margin: 0 4px;
    background: var(--tw-line);
  }

  .link {
    width: 5px;
    height: 5px;
    margin: 0 4px 0 6px;
    background: var(--tw-error);
  }

  .link.ok {
    background: var(--tw-dim);
  }

  @keyframes blink {
    50% {
      opacity: 0.45;
    }
  }

  @media (max-width: 760px) {
    .label,
    .rate,
    .spark,
    .stats {
      display: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .led.live {
      animation: none;
    }
  }
</style>
