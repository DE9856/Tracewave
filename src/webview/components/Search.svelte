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

<div class="search" role="search">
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
  .search {
    position: absolute;
    top: 8px;
    right: 10px;
    z-index: 5;
    width: min(300px, calc(100% - 20px));
    font-family: var(--tw-mono);
    font-size: 11px;
  }

  input {
    box-sizing: border-box;
    width: 100%;
    padding: 5px 8px;
    border: 1px solid var(--tw-path);
    border-radius: 0;
    background: var(--tw-bar);
    color: var(--tw-text);
    font: inherit;
    outline: none;
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--tw-path) 14%, transparent);
  }

  input::placeholder {
    color: var(--tw-dim);
  }

  ul {
    margin: 0;
    padding: 2px 0;
    list-style: none;
    max-height: 260px;
    overflow-y: auto;
    border: 1px solid var(--tw-line);
    border-top: none;
    background: color-mix(in srgb, var(--tw-bar) 97%, transparent);
  }

  li {
    display: flex;
    flex-direction: column;
    padding: 3px 8px;
    border-left: 2px solid transparent;
    cursor: pointer;
  }

  li.active {
    border-left-color: var(--tw-path);
    background: color-mix(in srgb, var(--tw-path) 10%, transparent);
  }

  .name {
    color: var(--tw-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .where {
    color: var(--tw-dim);
    font-size: 10px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .where b {
    font-weight: 400;
    color: color-mix(in srgb, var(--tw-text) 70%, var(--tw-dim));
  }

  li.none {
    color: var(--tw-dim);
    cursor: default;
  }
</style>
