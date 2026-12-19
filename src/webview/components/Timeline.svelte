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
    style:--progress="{duration > 0 ? (shown / duration) * 100 : 0}%"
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
    gap: 9px;
    height: 34px;
    padding: 0 8px;
    border-top: 1px solid var(--tw-line);
    background: var(--tw-bar);
    font-family: var(--tw-mono);
    font-size: 10.5px;
    color: var(--tw-dim);
  }

  /* The track: tick marks every 10 % under a thin green progress line. */
  input[type='range'] {
    flex: 1;
    min-width: 6rem;
    height: 16px;
    margin: 0;
    appearance: none;
    background:
      linear-gradient(var(--tw-path), var(--tw-path)) 0 50% / var(--progress) 2px no-repeat,
      linear-gradient(var(--tw-line), var(--tw-line)) 0 50% / 100% 1px no-repeat,
      repeating-linear-gradient(to right, var(--tw-border) 0 1px, transparent 1px calc(10% - 0.1px))
        0 100% / 100% 4px no-repeat;
    cursor: pointer;
  }

  input[type='range']::-webkit-slider-thumb {
    appearance: none;
    width: 3px;
    height: 14px;
    background: var(--tw-text);
    box-shadow: 0 0 6px var(--tw-path);
  }

  button,
  select {
    height: 22px;
    padding: 0 6px;
    border: 1px solid var(--tw-line);
    border-radius: 0;
    background: var(--tw-bg);
    color: var(--tw-text);
    font: inherit;
    cursor: pointer;
  }

  .play {
    min-width: 26px;
    color: var(--tw-path);
    border-color: color-mix(in srgb, var(--tw-path) 45%, transparent);
  }

  button:hover {
    border-color: var(--tw-border);
  }

  button:focus-visible,
  select:focus-visible,
  input:focus-visible {
    outline: 1px solid var(--vscode-focusBorder, var(--tw-path));
    outline-offset: 1px;
  }

  .time {
    font-variant-numeric: tabular-nums;
    color: var(--tw-text);
  }

  .label {
    max-width: 12rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  @media (max-width: 760px) {
    .label {
      display: none;
    }
  }
</style>
