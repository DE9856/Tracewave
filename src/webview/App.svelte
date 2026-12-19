<script lang="ts">
  import { onMount } from 'svelte';
  import {
    PROTOCOL_VERSION,
    isExtToWebview,
    type ExtToWebview,
    type MapStatusMessage,
    type ReplayStateMessage,
    type RunMode,
  } from '../shared/protocol';
  import Graph from './components/Graph.svelte';
  import Legend from './components/Legend.svelte';
  import Timeline from './components/Timeline.svelte';
  import Toolbar from './components/Toolbar.svelte';
  import type {
    ControllerEvents,
    MapController,
    MapStats,
    ThreadInfo,
    ViewOptions,
  } from './graph/controller';
  import { post } from './vscode-api';

  type Status = 'connecting' | 'connected' | 'mismatch';

  // UI state only. The graph lives in Cytoscape, owned by MapController.
  let status = $state<Status>('connecting');
  let extensionProtocol = $state<number | undefined>(undefined);
  let mode = $state<RunMode>('idle');
  let runLabel = $state('');
  let stats = $state<MapStats>({ files: 0, functions: 0, edges: 0, shown: 0 });
  let busy = $state(false);
  let hasGraph = $state(false);
  let fps = $state<number | undefined>(undefined);
  let mapStatus = $state<Omit<MapStatusMessage, 'type'>>({ state: 'idle' });
  let view = $state<ViewOptions>({ heat: false, ranOnly: false, folder: undefined, legend: true });
  let folders = $state<string[]>([]);
  let threads = $state<ThreadInfo[]>([]);
  let heatMax = $state(0);
  let replay = $state<Omit<ReplayStateMessage, 'type'>>({
    active: false,
    available: false,
    t: 0,
    duration: 0,
    playing: false,
    speed: 1,
    label: '',
  });

  let controller: MapController | undefined;

  const events: ControllerEvents = {
    onOpen: (node) => post({ type: 'open', node }),
    onToggle: (file, expanded) => post({ type: expanded ? 'expand' : 'collapse', file }),
    onStats: (s) => (stats = s),
    onBusy: (b) => (busy = b),
    onFolders: (f) => (folders = f),
    onThreads: (t) => (threads = t),
    onHeatMax: (max) => {
      if (max !== heatMax) heatMax = max;
    },
  };

  function setView(change: Partial<ViewOptions>): void {
    controller?.setView(change);
    view = controller?.view ?? { ...view, ...change };
  }

  const showLegend = $derived(mode !== 'idle' || view.heat || threads.length > 1);

  const connection = $derived(
    status === 'connected'
      ? `connected · protocol ${extensionProtocol}`
      : status === 'mismatch'
        ? `protocol mismatch: extension ${extensionProtocol}, webview ${PROTOCOL_VERSION}`
        : 'connecting…',
  );

  const mapping = $derived(
    mapStatus.state !== 'mapping'
      ? ''
      : mapStatus.total
        ? `Mapping ${mapStatus.done ?? 0}/${mapStatus.total} files…`
        : 'Finding files…',
  );

  const emptyText = $derived(
    mapping ||
      (mapStatus.state === 'no-folder'
        ? 'Open a folder to map it.'
        : 'No functions found. Check "tracewave.include", or install a language extension for these files.'),
  );

  const filteredText = $derived(
    view.ranOnly && heatMax === 0 && mode === 'idle'
      ? 'Nothing has run yet. Run something, or turn off "Only what ran".'
      : 'Nothing to show with these filters.',
  );

  function handle(message: ExtToWebview): void {
    switch (message.type) {
      case 'init':
        extensionProtocol = message.protocol;
        status = message.protocol === PROTOCOL_VERSION ? 'connected' : 'mismatch';
        break;
      case 'graph/reset':
        hasGraph = message.nodes.length > 0;
        controller?.reset(message.nodes, message.edges, message.expanded);
        break;
      case 'graph/patch':
        controller?.patch(message);
        break;
      case 'run/state':
        if (mode === 'idle' && message.mode !== 'idle') controller?.startRun();
        mode = message.mode;
        runLabel = message.label ?? '';
        if (message.mode === 'idle') controller?.clearActivity();
        break;
      case 'heat/reset':
        controller?.resetHeat(message.counts);
        break;
      case 'replay/state':
        replay = {
          active: message.active,
          available: message.available,
          t: message.t,
          duration: message.duration,
          playing: message.playing,
          speed: message.speed,
          label: message.label,
        };
        break;
      case 'activity':
        controller?.applyActivity(message);
        break;
      case 'reveal':
        controller?.reveal(message.node);
        break;
      case 'map/status':
        mapStatus = { ...message };
        break;
    }
  }

  onMount(() => {
    // Graph (a child) has mounted already, so the controller exists before `ready` is sent.
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (isExtToWebview(event.data)) handle(event.data);
    };
    window.addEventListener('message', onMessage);
    if (controller) view = controller.view;
    post({ type: 'ready', protocol: PROTOCOL_VERSION });
    // While something runs, report how often the map actually renders.
    const perf = setInterval(() => {
      const renders = controller?.takeRenderCount() ?? 0;
      if (mode === 'idle') {
        fps = undefined;
        return;
      }
      fps = renders;
      post({ type: 'perf', fps: renders });
    }, 1000);
    return () => {
      clearInterval(perf);
      window.removeEventListener('message', onMessage);
    };
  });
</script>

<div class="shell">
  <Toolbar
    {mode}
    label={runLabel}
    {stats}
    {busy}
    {fps}
    {connection}
    {view}
    {folders}
    canReplay={replay.available && !replay.active && mode === 'idle'}
    onfit={() => controller?.fit()}
    onrelayout={() => controller?.relayout()}
    onexpand={() => controller?.expandAll()}
    oncollapse={() => controller?.collapseAll()}
    onview={setView}
    onreplay={() => post({ type: 'replay/start' })}
  />
  <div class="stage">
    <Graph {events} onready={(c) => (controller = c)} />
    {#if status !== 'connected'}
      <p class="notice" data-status={status}>{connection}</p>
    {:else if !hasGraph}
      <p class="notice">{emptyText}</p>
    {:else if stats.shown === 0}
      <p class="notice">{filteredText}</p>
    {/if}
    {#if showLegend && hasGraph}
      <Legend
        {threads}
        heat={view.heat}
        {heatMax}
        open={view.legend}
        ontoggle={() => setView({ legend: !view.legend })}
      />
    {/if}
  </div>
  {#if replay.active}
    <Timeline
      t={replay.t}
      duration={replay.duration}
      playing={replay.playing}
      speed={replay.speed}
      label={replay.label}
      onplay={() => post({ type: 'replay/play' })}
      onpause={() => post({ type: 'replay/pause' })}
      onseek={(t) => post({ type: 'replay/seek', t })}
      onspeed={(speed) => post({ type: 'replay/speed', speed })}
      onclose={() => post({ type: 'replay/close' })}
    />
  {:else}
    <footer class="hint">
      {#if mapping && hasGraph}
        {mapping}
      {:else}
        Click a function to open it · double-click a file to expand or collapse it
      {/if}
    </footer>
  {/if}
</div>

<style>
  .shell {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .stage {
    position: relative;
    flex: 1;
    min-height: 0;
  }

  .notice {
    position: absolute;
    top: 40%;
    left: 0;
    right: 0;
    margin: 0;
    text-align: center;
    color: var(--vscode-descriptionForeground);
    pointer-events: none;
  }

  .notice[data-status='mismatch'] {
    color: var(--vscode-errorForeground);
  }

  .hint {
    padding: 0.25rem 0.6rem;
    font-size: 0.85em;
    color: var(--vscode-descriptionForeground);
    border-top: 1px solid var(--vscode-panel-border, transparent);
  }
</style>
