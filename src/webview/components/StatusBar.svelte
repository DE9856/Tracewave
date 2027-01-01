<script lang="ts">
  import type { Sentence } from '../../shared/sentence';

  export interface Action {
    label: string;
    run: () => void;
  }

  export interface MenuItem {
    label: string;
    /** Shown on the right, such as a keyboard shortcut. */
    hint?: string;
    /** On or off, for choices that stay. */
    checked?: boolean;
    run: () => void;
  }

  let {
    sentence,
    actions,
    menu,
  }: {
    sentence: Sentence;
    /** What can be done about the sentence; the first is the main one. */
    actions: Action[];
    /** Groups of items, with a gap between groups. */
    menu: MenuItem[][];
  } = $props();

  let open = $state(false);
  let root: HTMLDivElement | undefined = $state();
  let button: HTMLButtonElement | undefined = $state();

  const items = (): HTMLButtonElement[] => [
    ...(root?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]') ?? []),
  ];

  $effect(() => {
    if (open) items()[0]?.focus();
  });

  function close(): void {
    open = false;
    button?.focus();
  }

  function keydown(event: KeyboardEvent): void {
    if (!open) return;
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const last = all.length - 1;
    if (event.key === 'Escape') close();
    else if (event.key === 'ArrowDown') all[at >= last ? 0 : at + 1]?.focus();
    else if (event.key === 'ArrowUp') all[at <= 0 ? last : at - 1]?.focus();
    else if (event.key === 'Home') all[0]?.focus();
    else if (event.key === 'End') all[last]?.focus();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

<footer class="status">
  <p class="sentence" data-tone={sentence.tone} title={`${sentence.lead} ${sentence.rest}`}>
    <b>{sentence.lead}</b>
    {sentence.rest}
  </p>
  {#each actions as action, i (action.label)}
    <button type="button" class:main={i === 0} onclick={action.run}>{action.label}</button>
  {/each}
  <div
    class="more"
    role="presentation"
    bind:this={root}
    onkeydown={keydown}
    onfocusout={(event) => {
      if (!root?.contains(event.relatedTarget as Node | null)) open = false;
    }}
  >
    <button
      type="button"
      bind:this={button}
      aria-haspopup="menu"
      aria-expanded={open}
      onclick={() => (open = !open)}
    >
      More
    </button>
    {#if open}
      <div class="menu" role="menu" aria-label="More">
        {#each menu as group, g (g)}
          {#if group.length > 0}
            <div class="group" role="group">
              {#each group as item (item.label)}
                <button
                  type="button"
                  role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                  aria-checked={item.checked}
                  tabindex="-1"
                  onclick={() => {
                    close();
                    item.run();
                  }}
                >
                  <span class="tick" aria-hidden="true">{item.checked ? '✓' : ''}</span>
                  <span class="label">{item.label}</span>
                  {#if item.hint}<span class="hint">{item.hint}</span>{/if}
                </button>
              {/each}
            </div>
          {/if}
        {/each}
      </div>
    {/if}
  </div>
</footer>

<style>
  .status {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: none;
    min-height: 48px;
    padding: 0 16px 0 24px;
    color: var(--tw-dim);
  }

  .sentence {
    flex: 1;
    min-width: 0;
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  b {
    font-weight: 600;
    color: var(--tw-text);
  }

  [data-tone='error'] b {
    color: var(--tw-error);
  }

  [data-tone='warn'] b {
    color: var(--tw-warn);
  }

  button {
    flex: none;
    height: 30px;
    padding: 0 12px;
    border: 1px solid var(--tw-edge);
    border-radius: 4px;
    background: none;
    color: var(--tw-text);
    font: inherit;
    cursor: pointer;
  }

  button:hover,
  button[aria-expanded='true'] {
    background: var(--tw-panel);
  }

  .main {
    background: var(--tw-panel);
  }

  .main:hover {
    background: var(--tw-hover);
  }

  button:focus-visible {
    outline: 2px solid var(--tw-focus);
    outline-offset: 1px;
  }

  .more {
    position: relative;
  }

  .more > button {
    border-color: transparent;
    color: var(--tw-dim);
  }

  .more > button:hover,
  .more > button[aria-expanded='true'] {
    color: var(--tw-text);
  }

  .menu {
    position: absolute;
    right: 0;
    bottom: calc(100% + 6px);
    z-index: 6;
    min-width: 240px;
    max-height: calc(100vh - 90px);
    overflow-y: auto;
    padding: 6px;
    border: 1px solid var(--tw-edge);
    border-radius: 6px;
    background: var(--tw-panel);
  }

  .group + .group {
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--tw-edge);
  }

  .menu button {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 0 10px 0 6px;
    border: 0;
    text-align: left;
  }

  .menu button:hover,
  .menu button:focus {
    background: var(--tw-hover);
  }

  .tick {
    width: 14px;
  }

  .label {
    flex: 1;
  }

  .hint {
    color: var(--tw-dim);
  }

  @media (max-width: 480px) {
    .status {
      flex-wrap: wrap;
      padding: 8px 12px;
    }

    .sentence {
      flex-basis: 100%;
      white-space: normal;
    }

    .more {
      margin-left: auto;
    }
  }
</style>
