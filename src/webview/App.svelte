<script lang="ts">
  import { onMount } from 'svelte';
  import {
    PROTOCOL_VERSION,
    isExtToWebview,
    type CompareMessage,
    type ExtToWebview,
    type MapStatusMessage,
    type ReplayStateMessage,
    type RunMode,
  } from '../shared/protocol';
  import Graph from './components/Graph.svelte';
  import Legend from './components/Legend.svelte';
  import Search from './components/Search.svelte';
  import Slowest from './components/Slowest.svelte';
  import Compare from './components/Compare.svelte';
  import Timeline from './components/Timeline.svelte';
  import Toolbar from './components/Toolbar.svelte';
  import Tooltip from './components/Tooltip.svelte';
  import type {
    ControllerEvents,
    HoverInfo,
    MapController,
    MapStats,
    StuckInfo,
    ThreadInfo,
    TimedNode,
    ViewOptions,
  } from './graph/controller';
  import { post } from './vscode-api';
  import type { SearchHit } from '../shared/search';

  type Status = 'connecting' | 'connected' | 'mismatch';

  let searching = $state(false);
  let slowOpen = $state(false);
  let comparison = $state<CompareMessage | undefined>(undefined);
  let slowItems = $state<TimedNode[]>([]);

  function refreshSlowest(): void {
    slowItems = controller?.slowest(8) ?? [];
  }

  /** Reveals a search result; if a filter hides it, the filters are cleared first. */
  function pickHit(hit: SearchHit): void {
    searching = false;
    if (controller?.reveal(hit.node.id, true)) return;
    setView({ folder: undefined, ranOnly: false });
    controller?.reveal(hit.node.id, true);
  }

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
  let errors = $state(0);
  let stuck = $state<StuckInfo[]>([]);
  let stuckSeconds = $state(3);
  let loopSeconds = $state(10);
  let hover = $state<HoverInfo | undefined>(undefined);
  let stageWidth = $state(0);
  let stageHeight = $state(0);
  /** Calls per second: the current value and the last 30 seconds. */
  let rate = $state(0);
  let history = $state<number[]>([]);
  let callsThisSecond = 0;
  /** True for the first graph only: the map powers on once. */
  let booted = $state(false);
  let minimapCanvas = $state<HTMLCanvasElement | undefined>(undefined);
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
    onErrors: (total) => {
      if (total !== errors) errors = total;
    },
    onHover: (info) => (hover = info),
    onStuck: (s) => (stuck = s),
  };

  // Watch for stuck code only while it runs freely: not while the debugger or a replay is paused.
  $effect(() => {
    const running = mode === 'live' || mode === 'demo' || (mode === 'replay' && replay.playing);
    controller?.watchStalls(running ? stuckSeconds : 0, running ? loopSeconds : 0);
  });

  // The minimap follows the controller and its canvas, whichever exists last.
  $effect(() => {
    if (!minimapCanvas || !controller) return;
    return controller.attachMinimap(minimapCanvas);
  });

  function setView(change: Partial<ViewOptions>): void {
    controller?.setView(change);
    view = controller?.view ?? { ...view, ...change };
  }

  const showLegend = $derived(mode !== 'idle' || view.heat || threads.length > 1);

  const connection = $derived(
    status === 'connected'
      ? `Connected to the extension (protocol ${extensionProtocol})`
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
      case 'init': {
        const s = message.settings['stuckSeconds'];
        if (typeof s === 'number' && Number.isFinite(s)) stuckSeconds = s;
        const l = message.settings['loopSeconds'];
        if (typeof l === 'number' && Number.isFinite(l)) loopSeconds = l;
        extensionProtocol = message.protocol;
        status = message.protocol === PROTOCOL_VERSION ? 'connected' : 'mismatch';
        break;
      }
      case 'graph/reset':
        hasGraph = message.nodes.length > 0;
        controller?.reset(message.nodes, message.edges, message.expanded);
        if (hasGraph) requestAnimationFrame(() => (booted = true));
        break;
      case 'graph/patch':
        controller?.patch(message);
        break;
      case 'run/state':
        if (mode === 'idle' && message.mode !== 'idle') {
          controller?.startRun();
          history = [];
          rate = 0;
        }
        mode = message.mode;
        runLabel = message.label ?? '';
        if (message.mode === 'idle') controller?.clearActivity();
        break;
      case 'heat/reset':
        controller?.resetHeat(
          message.counts,
          message.errors ?? [],
          message.exceptions ?? [],
          message.time ?? [],
        );
        refreshSlowest();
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
        for (const { count } of message.touched) callsThisSecond += count;
        break;
      case 'reveal':
        controller?.reveal(message.node);
        break;
      case 'find':
        searching = true;
        break;
      case 'compare':
        comparison = message.active ? message : undefined;
        controller?.setCompare(message.changes ?? [], message.byTime === true);
        if (message.active) slowOpen = false;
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
    // Ctrl+F usually arrives as the "Find in Map" command (a VS Code keybinding); this covers
    // the cases where the key reaches the webview itself.
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        searching = true;
      } else if (event.key === 'Escape' && searching) {
        searching = false;
      }
    };
    window.addEventListener('keydown', onKey);
    if (controller) view = controller.view;
    post({ type: 'ready', protocol: PROTOCOL_VERSION });
    // While something runs, report how often the map actually renders.
    const perf = setInterval(() => {
      if (slowOpen || view.heatBy === 'time') refreshSlowest();
      const renders = controller?.takeRenderCount() ?? 0;
      const calls = callsThisSecond;
      callsThisSecond = 0;
      if (mode === 'idle') {
        fps = undefined;
        return;
      }
      fps = renders;
      rate = calls;
      history = [...history.slice(-29), calls];
      post({ type: 'perf', fps: renders });
    }, 1000);
    return () => {
      clearInterval(perf);
      window.removeEventListener('message', onMessage);
      window.removeEventListener('keydown', onKey);
    };
  });
</script>

<div class="shell">
  <Toolbar
    {mode}
    paused={mode === 'replay' && !replay.playing}
    label={runLabel}
    {stats}
    {busy}
    {rate}
    {history}
    {errors}
    {stuck}
    connected={status === 'connected'}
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
    oncompare={() => post({ type: 'compare/start' })}
    onsearch={() => (searching = !searching)}
    {searching}
    onslowest={() => {
      slowOpen = !slowOpen;
      if (slowOpen) refreshSlowest();
    }}
    {slowOpen}
    onopenstuck={(s) =>
      post(
        s.line === undefined
          ? { type: 'open', node: s.node }
          : { type: 'open', node: s.node, line: s.line },
      )}
  />
  <div
    class="stage"
    class:booted
    bind:clientWidth={stageWidth}
    bind:clientHeight={stageHeight}
    title={fps !== undefined ? `${fps} map frames per second` : undefined}
  >
    <Graph {events} onready={(c) => (controller = c)} />
    {#if hasGraph}<div class="scan" aria-hidden="true"></div>{/if}
    {#if status !== 'connected'}
      <p class="notice" data-status={status}>{connection}</p>
    {:else if !hasGraph}
      <p class="notice">{emptyText}</p>
    {:else if stats.shown === 0}
      <p class="notice">{filteredText}</p>
    {/if}
    {#if hover}
      <Tooltip info={hover} width={stageWidth} height={stageHeight} />
    {/if}
    {#if comparison && hasGraph}
      <Compare
        before={comparison.before ?? 'before'}
        after={comparison.after ?? 'after'}
        byTime={comparison.byTime === true}
        changes={comparison.changes ?? []}
        describe={(id) => controller?.describe(id)}
        onpick={(id) => {
          if (!controller?.reveal(id, true)) {
            setView({ folder: undefined, ranOnly: false });
            controller?.reveal(id, true);
          }
        }}
        onclose={() => post({ type: 'compare/close' })}
      />
    {:else if slowOpen && hasGraph}
      <Slowest
        items={slowItems}
        byTime={view.heatBy === 'time'}
        onpick={(item) => {
          if (!controller?.reveal(item.id, true)) {
            setView({ folder: undefined, ranOnly: false });
            controller?.reveal(item.id, true);
          }
        }}
        onbytime={(on) => {
          setView(on ? { heatBy: 'time', heat: true } : { heatBy: 'calls' });
          refreshSlowest();
        }}
        onclose={() => (slowOpen = false)}
      />
    {/if}
    {#if searching && hasGraph}
      <Search
        search={(q) => controller?.search(q) ?? []}
        onpick={pickHit}
        onclose={() => (searching = false)}
      />
    {/if}
    {#if showLegend && hasGraph}
      <Legend
        {threads}
        heat={view.heat}
        {heatMax}
        slowest={slowItems[0]?.own ?? 0}
        byTime={view.heatBy === 'time'}
        {errors}
        open={view.legend}
        ontoggle={() => setView({ legend: !view.legend })}
      />
    {/if}
    {#if hasGraph && stats.shown > 0}
      <canvas class="minimap" bind:this={minimapCanvas} title="Overview: click to move the view"
      ></canvas>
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
  {:else if mapping && hasGraph}
    <footer class="hint">{mapping}</footer>
  {/if}
</div>

<style>
  .shell {
    display: flex;
    flex-direction: column;
    height: 100%;
    background: var(--tw-bg);
  }

  .stage {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  /* Power-on: the map fades in under one scan line, once. */
  .stage :global(.graph) {
    opacity: 0;
    transition: opacity 420ms ease-out 80ms;
  }

  .stage.booted :global(.graph) {
    opacity: 1;
  }

  .scan {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 1px;
    z-index: 3;
    background: var(--tw-path);
    box-shadow: 0 0 8px var(--tw-path);
    opacity: 0;
    pointer-events: none;
  }

  .booted .scan {
    animation: scan 620ms ease-in-out 1;
  }

  @keyframes scan {
    0% {
      top: 0;
      opacity: 0.9;
    }
    100% {
      top: 100%;
      opacity: 0;
    }
  }

  .notice {
    position: absolute;
    top: 40%;
    left: 0;
    right: 0;
    margin: 0;
    padding: 0 1.5rem;
    text-align: center;
    font-family: var(--tw-mono);
    font-size: 11px;
    color: var(--tw-dim);
    pointer-events: none;
  }

  .notice[data-status='mismatch'] {
    color: var(--tw-error);
  }

  .minimap {
    position: absolute;
    right: 8px;
    bottom: 8px;
    z-index: 3;
    width: 132px;
    height: 84px;
    border: 1px solid var(--tw-line);
    background: color-mix(in srgb, var(--tw-bg) 88%, transparent);
    cursor: crosshair;
  }

  .hint {
    padding: 4px 10px;
    border-top: 1px solid var(--tw-line);
    background: var(--tw-bar);
    font-family: var(--tw-mono);
    font-size: 10px;
    color: var(--tw-dim);
  }

  @media (max-width: 760px) {
    .minimap {
      display: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .stage :global(.graph) {
      transition: none;
    }

    .booted .scan {
      animation: none;
    }
  }
</style>
