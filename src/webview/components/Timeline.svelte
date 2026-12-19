<script lang="ts">
  import { REPLAY_SPEEDS } from '../../shared/protocol';

  let {
    t,
    duration,
    playing,
    speed,
    label,
    onplay,
    onpause,
    onseek,
    onspeed,
    onclose,
  }: {
    t: number;
    duration: number;
    playing: boolean;
    speed: number;
    label: string;
    onplay: () => void;
    onpause: () => void;
    onseek: (t: number) => void;
    onspeed: (speed: number) => void;
    onclose: () => void;
  } = $props();

  // Position updates arrive a few times a second; between them the slider moves on its own.
  let now = $state(performance.now());
  let receivedAt = performance.now();
  let dragging = $state<number | undefined>(undefined);
  $effect(() => {
    void t;
    void playing;
    receivedAt = performance.now();
  });
  const shown = $derived(
    dragging ?? (playing ? Math.min(duration, t + ((now - receivedAt) / 1000) * speed) : t),
  );

  // Animate only while playing.
  $effect(() => {
    if (!playing) return;
    let frame = 0;
    const loop = (): void => {
      now = performance.now();
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  });

  function clock(seconds: number): string {
    const m = Math.floor(seconds / 60);
    const s = seconds - m * 60;
    return `${m}:${s.toFixed(1).padStart(4, '0')}`;
  }
</script>

<div class="timeline" role="group" aria-label="Replay">
  <button
    type="button"
    class="play"
    onclick={() => (playing ? onpause() : onplay())}
    aria-label={playing ? 'Pause' : 'Play'}
    title={playing ? 'Pause' : 'Play'}
  >
    {playing ? '❚❚' : '▶'}
  </button>
  <input
    type="range"
    min="0"
    max={duration}
    step="0.01"
    value={shown}
    aria-label="Position in the recording"
    oninput={(e) => {
      dragging = Number(e.currentTarget.value);
      onseek(dragging);
    }}
    onchange={() => (dragging = undefined)}
  />
  <span class="time">{clock(shown)} / {clock(duration)}</span>
  <select
    aria-label="Speed"
    title="Playback speed"
    value={speed}
    onchange={(e) => onspeed(Number(e.currentTarget.value))}
  >
    {#each REPLAY_SPEEDS as s (s)}
      <option value={s}>{s}×</option>
    {/each}
  </select>
  <span class="label" title={label}>{label}</span>
  <button type="button" onclick={onclose} title="Close the replay and show the workspace map">
    Close
  </button>
</div>

<style>
  .timeline {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.3rem 0.6rem;
    border-top: 1px solid var(--vscode-panel-border, transparent);
    background: var(--vscode-sideBar-background, var(--vscode-editor-background));
    font-size: 0.92em;
  }

  input[type='range'] {
    flex: 1;
    min-width: 6rem;
    accent-color: var(--vscode-charts-orange, #f2a33a);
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

  .play {
    min-width: 2rem;
    color: var(--vscode-button-foreground);
    background: var(--vscode-button-background);
  }

  button:focus-visible,
  select:focus-visible,
  input:focus-visible {
    outline: 1px solid var(--vscode-focusBorder);
    outline-offset: 1px;
  }

  .time {
    font-family: var(--vscode-editor-font-family);
    font-variant-numeric: tabular-nums;
    color: var(--vscode-descriptionForeground);
  }

  .label {
    max-width: 12rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--vscode-descriptionForeground);
  }
</style>
