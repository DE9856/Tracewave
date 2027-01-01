<script lang="ts">
  import type { SearchHit } from '../../shared/search';

  let {
    search,
    onpick,
    onclose,
  }: {
    /** Best matches for a query. */
    search: (query: string) => SearchHit[];
    /** Reveal this node on the map. */
    onpick: (hit: SearchHit) => void;
    onclose: () => void;
  } = $props();

  let query = $state('');
  let active = $state(0);
  let input: HTMLInputElement | undefined = $state();
  const hits = $derived(search(query));

  $effect(() => {
    input?.focus();
    input?.select();
  });

  // A new query starts at its best match.
  $effect(() => {
    void query;
    active = 0;
  });

  function pick(i: number): void {
    const hit = hits[i];
    if (hit) onpick(hit);
  }

  function keydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') {
      active = hits.length === 0 ? 0 : (active + 1) % hits.length;
    } else if (event.key === 'ArrowUp') {
      active = hits.length === 0 ? 0 : (active - 1 + hits.length) % hits.length;
    } else if (event.key === 'Enter') {
      pick(active);
    } else if (event.key === 'Escape') {
      onclose();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  /** The folder of a file, for the second line ("shop/"), or "" at the root. */
  const folder = (file: string): string => file.slice(0, file.lastIndexOf('/') + 1);
  const base = (file: string): string => file.slice(file.lastIndexOf('/') + 1);
</script>

<div class="tw-list search" role="search">
  <input
    bind:this={input}
    bind:value={query}
    onkeydown={keydown}
    placeholder="Find a function"
    aria-label="Find a function on the map"
    aria-controls="tw-search-results"
    aria-activedescendant={hits[active] ? `tw-hit-${active}` : undefined}
    spellcheck="false"
    autocomplete="off"
  />
  {#if query.trim() !== ''}
    <ul id="tw-search-results" role="listbox" aria-label="Matches">
      {#each hits as hit, i (hit.node.id)}
        <li
          id="tw-hit-{i}"
          role="option"
          aria-selected={i === active}
          class:active={i === active}
          onmousedown={(event) => {
            event.preventDefault();
            pick(i);
          }}
          onmousemove={() => (active = i)}
        >
          <span class="name">{hit.node.kind === 'file' ? base(hit.node.file) : hit.node.name}</span>
          <span class="where">
            {#if hit.node.kind === 'file'}{folder(hit.node.file) || 'file'}{:else}{folder(
                hit.node.file,
              )}<b>{base(hit.node.file)}</b>{/if}
          </span>
        </li>
      {:else}
        <li class="none">No function matches “{query.trim()}”</li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  input {
    box-sizing: border-box;
    width: 100%;
    height: 40px;
    padding: 0 14px;
    border: 0;
    border-radius: 6px;
    background: none;
    color: var(--tw-text);
    font: inherit;
    outline: none;
  }

  .search:focus-within {
    border-color: var(--tw-focus);
  }

  input::placeholder {
    color: var(--tw-dim);
  }

  ul {
    margin: 0;
    padding: 0 6px 6px;
    overflow-y: auto;
    list-style: none;
  }

  li {
    display: flex;
    align-items: baseline;
    gap: 10px;
    padding: 5px 8px;
    border-radius: 4px;
    cursor: pointer;
  }

  li.active {
    background: var(--tw-hover);
    outline: 1px solid transparent;
  }

  :global(body.vscode-high-contrast) li.active,
  :global(body.vscode-high-contrast-light) li.active {
    outline-color: var(--tw-focus);
  }

  .where {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .where b {
    font-weight: 400;
  }

  li.none {
    cursor: default;
  }
</style>
