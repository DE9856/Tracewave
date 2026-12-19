<script lang="ts">
  import { onMount } from 'svelte';
  import { PROTOCOL_VERSION, isExtToWebview } from '../shared/protocol';
  import { post } from './vscode-api';

  type Status = 'connecting' | 'connected' | 'mismatch';

  let status = $state<Status>('connecting');
  let extensionProtocol = $state<number | undefined>(undefined);

  onMount(() => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      const message = event.data;
      if (!isExtToWebview(message)) return;
      switch (message.type) {
        case 'init':
          extensionProtocol = message.protocol;
          status = message.protocol === PROTOCOL_VERSION ? 'connected' : 'mismatch';
          break;
      }
    };
    window.addEventListener('message', onMessage);
    post({ type: 'ready', protocol: PROTOCOL_VERSION });
    return () => window.removeEventListener('message', onMessage);
  });
</script>

<main>
  <h1>Tracewave</h1>
  <p class="tagline">See your code run.</p>
  <p class="status" data-status={status}>
    {#if status === 'connected'}
      connected · protocol {extensionProtocol}
    {:else if status === 'mismatch'}
      protocol mismatch: extension {extensionProtocol}, webview {PROTOCOL_VERSION}
    {:else}
      connecting…
    {/if}
  </p>
</main>

<style>
  main {
    padding: 1.5rem 2rem;
  }

  h1 {
    margin: 0;
    font-size: 1.6rem;
    font-weight: 600;
  }

  .tagline {
    margin: 0.25rem 0 1.5rem;
    color: var(--vscode-descriptionForeground);
  }

  .status {
    display: inline-block;
    margin: 0;
    padding: 0.2rem 0.6rem;
    border-radius: 999px;
    font-family: var(--vscode-editor-font-family);
    font-size: 0.85em;
    color: var(--vscode-badge-foreground);
    background: var(--vscode-badge-background);
  }

  .status[data-status='mismatch'] {
    color: var(--vscode-errorForeground);
    background: transparent;
    border: 1px solid var(--vscode-errorForeground);
  }
</style>
