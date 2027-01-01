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
  import { sentence, type Sentence } from '../shared/sentence';
  import type { SearchHit } from '../shared/search';
  import Compare from './components/Compare.svelte';
  import Graph from './components/Graph.svelte';
  import Search from './components/Search.svelte';
  import Slowest from './components/Slowest.svelte';
  import StatusBar, { type Action, type MenuItem } from './components/StatusBar.svelte';
  import Timeline from './components/Timeline.svelte';
  import type {
    ControllerEvents,
    FailureInfo,
    FocusInfo,
    MapController,
    MapStats,
    StepInfo,
    StuckInfo,
    TimedNode,
    ViewOptions,
  } from './graph/controller';
  import { post } from './vscode-api';

  // UI state only. The graph lives in Cytoscape, owned by MapController.
  let status = $state<'connecting' | 'connected' | 'mismatch'>('connecting');
  let extensionProtocol = $state<number | undefined>(undefined);
  let mode = $state<RunMode>('idle');
  /** The run was sampled, so its counts are estimates. */
  let estimated = $state(false);
  let stats = $state<MapStats>({
    files: 0,
    functions: 0,
    shown: 0,
    open: undefined,
    level: 'functions',
  });
  let hasGraph = $state(false);
  let mapStatus = $state<Omit<MapStatusMessage, 'type'>>({ state: 'idle' });
  let view = $state<ViewOptions>({ ranOnly: false, folder: undefined });
  let folders = $state<string[]>([]);
  let step = $state<StepInfo | undefined>(undefined);
  let focus = $state<FocusInfo | undefined>(undefined);
  let failure = $state<FailureInfo | undefined>(undefined);
  let stuck = $state<StuckInfo[]>([]);
  let stuckSeconds = $state(3);
  let loopSeconds = $state(10);
  let panel = $state<'search' | 'slowest' | 'folders' | undefined>(undefined);
  let comparison = $state<CompareMessage | undefined>(undefined);
  let slowItems = $state<TimedNode[]>([]);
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
    onFolders: (f) => (folders = f),
    onStep: (s) => (step = s),
    onFocus: (info) => (focus = info),
    onFailure: (info) => (failure = info),
    onStuck: (s) => (stuck = s),
  };

  // Watch for stuck code only while it runs freely: not while the debugger or a replay is paused.
  $effect(() => {
    const running = mode === 'live' || mode === 'demo' || (mode === 'replay' && replay.playing);
    controller?.watchStalls(running ? stuckSeconds : 0, running ? loopSeconds : 0);
  });

  function setView(change: Partial<ViewOptions>): void {
    controller?.setView(change);
    view = controller?.view ?? { ...view, ...change };
  }

  function refreshSlowest(): void {
    slowItems = controller?.slowest(10) ?? [];
  }

  /** Shows a function on the map; if a filter hides it, the filters are cleared first. */
  function show(id: string): void {
    if (controller?.reveal(id, true)) return;
    setView({ folder: undefined, ranOnly: false });
    controller?.reveal(id, true);
  }

  function pickHit(hit: SearchHit): void {
    panel = undefined;
    show(hit.node.id);
  }

  function openAt(node: string, line: number | undefined): void {
    post(line === undefined ? { type: 'open', node } : { type: 'open', node, line });
  }

  const mapping = $derived(
    mapStatus.state !== 'mapping'
      ? ''
      : mapStatus.total
        ? `${mapStatus.done ?? 0} of ${mapStatus.total} files`
        : 'the files of this folder',
  );

  const notice = $derived(
    status === 'mismatch'
      ? `The map and the extension don't match (protocol ${PROTOCOL_VERSION} and ${extensionProtocol}). Reload the window.`
      : status === 'connecting'
        ? 'Connecting to the extension…'
        : !hasGraph
          ? mapping
            ? `Mapping ${mapping}…`
            : mapStatus.state === 'no-folder'
              ? 'Open a folder to map it.'
              : 'No functions found. Check the tracewave.include setting, or install a language extension for these files.'
          : stats.shown === 0
            ? view.ranOnly
              ? 'Nothing has run yet. Run a file, or turn off “Only what ran” in More.'
              : 'Nothing to show in this folder. Choose another one in More.'
            : '',
  );

  const stall = $derived(stuck[0]);

  const said = $derived.by((): Sentence => {
    if (mapping && mode === 'idle' && !focus) {
      return { lead: 'Mapping', rest: mapping, tone: 'plain' };
    }
    return sentence({
      mode,
      paused: mode === 'replay' && !replay.playing,
      estimated,
      files: stats.files,
      functions: stats.functions,
      focus,
      step,
      failure: mode === 'replay' ? undefined : failure,
      stuck: stall && { ...stall, seconds: stall.ms / 1000 },
    });
  });

  // Buttons only for what stays: a clicked file, stuck code or the run's failure. Ones for
  // whatever the pointer happens to be on would vanish on the way to them.
  const actions = $derived.by((): Action[] => {
    if (focus?.picked) {
      const { id, kind } = focus;
      const open = { label: 'Open file', run: () => post({ type: 'open', node: id }) };
      return kind === 'file'
        ? [{ label: 'Show its functions', run: () => controller?.openFile(id) }, open]
        : [{ label: 'Go to code', run: () => post({ type: 'open', node: id }) }];
    }
    if (stall) {
      return [{ label: 'Go to code', run: () => openAt(stall.node, stall.line) }];
    }
    if (failure && !step && mode === 'idle') {
      const { id, line, name } = failure;
      const go = {
        label: line === undefined ? `Go to ${name}` : `Go to line ${line + 1}`,
        run: () => openAt(id, line),
      };
      return replay.available
        ? [go, { label: 'Replay', run: () => post({ type: 'replay/start' }) }]
        : [go];
    }
    return [];
  });

  const menu = $derived.by((): MenuItem[][] => [
    [
      { label: 'Find a function', hint: 'Ctrl+F', run: () => (panel = 'search') },
      {
        label: 'Slowest functions',
        run: () => {
          refreshSlowest();
          panel = 'slowest';
        },
      },
      { label: 'Compare two runs', run: () => post({ type: 'compare/start' }) },
      ...(replay.available && !replay.active && mode === 'idle'
        ? [{ label: 'Replay the last run', run: () => post({ type: 'replay/start' }) }]
        : []),
    ],
    [
      {
        label: 'Only what ran',
        checked: view.ranOnly,
        run: () => setView({ ranOnly: !view.ranOnly }),
      },
      ...(folders.length > 1 ? [{ label: 'Choose a folder', run: () => (panel = 'folders') }] : []),
      { label: 'Fit map to window', run: () => controller?.fit() },
    ],
  ]);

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
        break;
      case 'graph/patch':
        controller?.patch(message);
        break;
      case 'run/state':
        if (mode === 'idle' && message.mode !== 'idle') {
          controller?.startRun();
        }
        mode = message.mode;
        if (message.mode !== 'idle') estimated = /\bsampled\b/.test(message.label ?? '');
        if (message.mode === 'idle') controller?.finishRun();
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
        break;
      case 'reveal':
        controller?.reveal(message.node);
        break;
      case 'find':
        panel = 'search';
        break;
      case 'compare':
        comparison = message.active ? message : undefined;
        controller?.setCompare(message.changes ?? [], message.byTime === true);
        if (message.active) panel = undefined;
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
        panel = 'search';
      } else if (event.key === 'Escape') {
        panel = undefined;
      }
    };
    window.addEventListener('keydown', onKey);
    if (controller) view = controller.view;
    post({ type: 'ready', protocol: PROTOCOL_VERSION });
    // While something runs, report how often the map actually renders.
    const perf = setInterval(() => {
      if (panel === 'slowest') refreshSlowest();
      const fps = controller?.takeRenderCount() ?? 0;
      if (mode !== 'idle') post({ type: 'perf', fps });
    }, 1000);
    return () => {
      clearInterval(perf);
      window.removeEventListener('message', onMessage);
      window.removeEventListener('keydown', onKey);
    };
  });
</script>

<div class="shell">
  <div class="stage">
    <div class="map" class:beside={hasGraph && (panel ? panel !== 'search' : !!comparison)}>
      <Graph {events} onready={(c) => (controller = c)} />
    </div>
    {#if notice}
      <p class="notice" data-status={status}>{notice}</p>
    {/if}
    {#if stats.open !== undefined}
      <button type="button" class="back" onclick={() => controller?.openFile(undefined)}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5" /></svg>
        All files
      </button>
    {/if}
    {#if hasGraph}
      {#if panel === 'search'}
        <Search
          search={(q) => controller?.search(q) ?? []}
          onpick={pickHit}
          onclose={() => (panel = undefined)}
        />
      {:else if panel === 'slowest'}
        <Slowest
          items={slowItems}
          onpick={(item) => show(item.id)}
          onclose={() => (panel = undefined)}
        />
      {:else if panel === 'folders'}
        <section class="tw-list" aria-label="Folders">
          <header>
            <h2>Show one folder</h2>
            <button type="button" onclick={() => (panel = undefined)}>Close</button>
          </header>
          <ol>
            {#each [undefined, ...folders] as folder (folder ?? '*')}
              <li>
                <button
                  type="button"
                  aria-pressed={view.folder === folder}
                  onclick={() => {
                    controller?.openFile(undefined);
                    setView({ folder });
                    panel = undefined;
                  }}
                >
                  <span class="name">
                    {folder === undefined ? 'All folders' : folder === '' ? 'Root files' : folder}
                  </span>
                  {#if view.folder === folder}<span>shown now</span>{/if}
                </button>
              </li>
            {/each}
          </ol>
        </section>
      {:else if comparison}
        <Compare
          before={comparison.before ?? 'before'}
          after={comparison.after ?? 'after'}
          byTime={comparison.byTime === true}
          changes={comparison.changes ?? []}
          describe={(id) => controller?.describe(id)}
          onpick={show}
          onclose={() => post({ type: 'compare/close' })}
        />
      {/if}
    {/if}
  </div>
  {#if hasGraph}
    <StatusBar sentence={said} {actions} {menu} />
  {/if}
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

  .map {
    position: absolute;
    inset: 0;
  }

  /* A list next to the map, not on top of it. */
  @media (min-width: 900px) {
    .map.beside {
      right: 376px;
    }
  }

  .notice {
    position: absolute;
    top: 40%;
    left: 0;
    right: 0;
    max-width: 52ch;
    margin: 0 auto;
    padding: 0 24px;
    text-align: center;
    color: var(--tw-dim);
    pointer-events: none;
  }

  .notice[data-status='mismatch'] {
    color: var(--tw-error);
  }

  .back {
    position: absolute;
    top: 16px;
    left: 16px;
    z-index: 4;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 12px 0 8px;
    border: 0;
    border-radius: 4px;
    background: var(--tw-panel);
    color: var(--tw-text);
    font: inherit;
    cursor: pointer;
  }

  .back:hover {
    background: var(--tw-hover);
  }

  .back:focus-visible {
    outline: 2px solid var(--tw-focus);
    outline-offset: 1px;
  }

  .back svg {
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
  }
</style>
