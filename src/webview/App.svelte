<script lang="ts">
  import { onMount } from 'svelte';
  import {
    PROTOCOL_VERSION,
    isExtToWebview,
    type ExtToWebview,
    type MapStatusMessage,
    type RunMode,
  } from '../shared/protocol';
  import Graph from './components/Graph.svelte';
  import Toolbar from './components/Toolbar.svelte';
  import type { ControllerEvents, MapController, MapStats } from './graph/controller';
  import { post } from './vscode-api';

  type Status = 'connecting' | 'connected' | 'mismatch';

  // UI state only. The graph lives in Cytoscape, owned by MapController.
  let status = $state<Status>('connecting');
  let extensionProtocol = $state<number | undefined>(undefined);
  let mode = $state<RunMode>('idle');
  let runLabel = $state('');
  let stats = $state<MapStats>({ files: 0, functions: 0, edges: 0 });
  let busy = $state(false);
  let hasGraph = $state(false);
  let fps = $state<number | undefined>(undefined);
  let mapStatus = $state<Omit<MapStatusMessage, 'type'>>({ state: 'idle' });

  let controller: MapController | undefined;

  const events: ControllerEvents = {
    onOpen: (node) => post({ type: 'open', node }),
    onToggle: (file, expanded) => post({ type: expanded ? 'expand' : 'collapse', file }),
    onStats: (s) => (stats = s),
    onBusy: (b) => (busy = b),
  };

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
        mode = message.mode;
        runLabel = message.label ?? '';
        if (message.mode === 'idle') controller?.clearActivity();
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
    onfit={() => controller?.fit()}
    onrelayout={() => controller?.relayout()}
    onexpand={() => controller?.expandAll()}
    oncollapse={() => controller?.collapseAll()}
  />
  <div class="stage">
    <Graph {events} onready={(c) => (controller = c)} />
    {#if status !== 'connected'}
      <p class="notice" data-status={status}>{connection}</p>
    {:else if !hasGraph}
      <p class="notice">{emptyText}</p>
    {/if}
  </div>
  <footer class="hint">
    {#if mapping && hasGraph}
      {mapping}
    {:else}
      Click a function to open it · double-click a file to expand or collapse it
    {/if}
  </footer>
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
