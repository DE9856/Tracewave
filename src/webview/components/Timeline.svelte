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

<div class="timeline" role="group" aria-label={`Replay of ${label}`}>
  <button type="button" class="play" onclick={() => (playing ? onpause() : onplay())}>
    {playing ? 'Pause' : 'Play'}
  </button>
  <input
    type="range"
    min="0"
    max={duration}
    step="0.01"
    value={shown}
    style:--progress="{duration > 0 ? (shown / duration) * 100 : 0}%"
    aria-label="Position in the recording"
    aria-valuetext={`${clock(shown)} of ${clock(duration)}`}
    oninput={(e) => {
      dragging = Number(e.currentTarget.value);
      onseek(dragging);
    }}
    onchange={() => (dragging = undefined)}
  />
  <span class="time">{clock(shown)} / {clock(duration)}</span>
  <select aria-label="Speed" value={speed} onchange={(e) => onspeed(Number(e.currentTarget.value))}>
    {#each REPLAY_SPEEDS as s (s)}
      <option value={s}>{s}×</option>
    {/each}
  </select>
  <button type="button" onclick={onclose}>Close replay</button>
</div>

<style>
  .timeline {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: none;
    padding: 0 16px 12px 24px;
    color: var(--tw-dim);
  }

  /* A line like the ones on the map, with the train as its handle. */
  input[type='range'] {
    flex: 1;
    min-width: 5rem;
    height: 22px;
    margin: 0;
    appearance: none;
    background:
      linear-gradient(var(--tw-text), var(--tw-text)) 0 50% / var(--progress) 6px no-repeat,
      linear-gradient(var(--tw-hover), var(--tw-hover)) 0 50% / 100% 6px no-repeat;
    cursor: pointer;
  }

  input[type='range']::-webkit-slider-thumb {
    appearance: none;
    width: 18px;
    height: 18px;
    border: 4px solid var(--tw-text);
    border-radius: 50%;
    background: var(--tw-bg);
  }

  button,
  select {
    height: 30px;
    padding: 0 12px;
    border: 1px solid var(--tw-edge);
    border-radius: 4px;
    background: var(--tw-bg);
    color: var(--tw-text);
    font: inherit;
    cursor: pointer;
  }

  select {
    padding: 0 6px;
  }

  .play {
    min-width: 68px;
    background: var(--tw-panel);
  }

  button:hover,
  select:hover {
    background: var(--tw-hover);
  }

  button:focus-visible,
  select:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--tw-focus);
    outline-offset: 1px;
  }

  .time {
    font-variant-numeric: tabular-nums;
  }

  @media (max-width: 480px) {
    .timeline {
      flex-wrap: wrap;
      padding: 0 12px 10px;
    }

    input[type='range'] {
      flex-basis: 50%;
    }
  }
</style>
