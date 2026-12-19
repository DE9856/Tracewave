<script lang="ts">
  import { onMount } from 'svelte';
  import { MapController, type ControllerEvents } from '../graph/controller';

  let {
    events,
    onready,
  }: { events: ControllerEvents; onready: (controller: MapController) => void } = $props();

  let container: HTMLDivElement;

  onMount(() => {
    const controller = new MapController(container, events);
    onready(controller);
    return () => controller.dispose();
  });
</script>

<div class="graph" bind:this={container}></div>

<style>
  .graph {
    position: absolute;
    inset: 0;
  }
</style>
