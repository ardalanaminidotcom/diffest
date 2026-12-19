<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { FileGroups } from "./category-settings.js";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import listFilter from "@iconify-icons/lucide/list-filter";
import search from "@iconify-icons/lucide/search";
import x from "@iconify-icons/lucide/x";
import { type ComponentProps, type Snippet, tick } from "svelte";
import ReviewFileTree from "./review-file-tree.svelte";
import Button from "./ui/button.svelte";

interface Properties extends ComponentProps<typeof ReviewFileTree> {
  status: string;
  reviewedCount?: number;
  lineTotals: {
    added: number;
    removed: number;
  };
  children?: Snippet;
}

const { status, reviewedCount, lineTotals, children, groups, ...tree }: Properties = $props();
const count = $derived(tree.files.length);
const reviewed = $derived(reviewedCount ?? tree.viewed.size);
let searching = $state(false);
let query = $state("");
let unreviewed = $state(false);
let searchField = $state<HTMLInputElement>();
let searchButton: HTMLButtonElement | undefined = $state();

// Retain stream indices so filtered folders only mark the files they show.
const visible = $derived.by(() => {
  const term = query.trim().toLowerCase();
  if (!term && !unreviewed) return groups;
  const result: FileGroups = new Map();
  for (const [category, subgroups] of groups) {
    const matches = new Map<string | null, number[]>();
    for (const [name, indices] of subgroups) {
      const files = indices.filter(index => (!unreviewed || !tree.viewed.has(index))
        && tree.paths[index]?.toLowerCase().includes(term));
      if (files.length > 0) matches.set(name, files);
    }
    if (matches.size > 0) result.set(category, matches);
  }
  return result;
});

async function toggleSearch(): Promise<void> {
  searching = !searching;
  query = "";
  await tick();
  if (searching) searchField?.focus();
  else searchButton?.focus();
}
</script>

<header class="shrink-0 px-[16px] pt-3 pb-4">
  <div class="flex flex-wrap items-center gap-1">
    <strong class="me-auto text-[14px]">Files <span class="text-[12px] font-normal text-muted">{count}</span></strong>
    {#if lineTotals.added || lineTotals.removed}
      <span class="flex gap-1.5 font-mono text-[12px] font-semibold tabular-nums" role="group"
        aria-label={`Total lines added ${ lineTotals.added }, lines removed ${ lineTotals.removed }`}>
        {#if lineTotals.added}<span class="text-added-ink" aria-hidden="true">+{lineTotals.added.toLocaleString("en")}</span>{/if}
        {#if lineTotals.removed}<span class="text-removed-ink" aria-hidden="true">-{lineTotals.removed.toLocaleString("en")}</span>{/if}
      </span>
    {/if}
    {#if count}
      <div class="-me-1 flex gap-0.5 text-muted [--ui-control-height:28px] [--ui-icon-size:15px]">
        <Button variant="quiet" title="Search files" aria-label="Search files" aria-expanded={searching}
          bind:element={searchButton} onclick={toggleSearch}><Icon icon={search} class="ui-icon" aria-hidden="true" /></Button>
        <Button variant="quiet" aria-label="Unreviewed only" title={unreviewed ? "Show all files" : "Show unreviewed files"}
          aria-pressed={unreviewed} onclick={() => { unreviewed = !unreviewed; }}>
          <Icon icon={listFilter} class="ui-icon" aria-hidden="true" />
        </Button>
      </div>
    {/if}
  </div>
  {#if status}
    <div class="mt-1 flex justify-between gap-2 text-[12px] text-muted">
      <p id="review-progress" class="m-0" role="status">{status}</p>
      {#if count}<span aria-hidden="true">{Math.round(reviewed / count * 100)}%</span>{/if}
    </div>
  {/if}
  {#if count}
    <progress class="mt-2 block h-[4px] w-full appearance-none overflow-hidden rounded-full border-0 bg-divider
      [&::-webkit-progress-bar]:bg-divider [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-(--ui-fill)
      [&::-moz-progress-bar]:bg-(--ui-fill)"
      aria-label="Review progress" value={reviewed} max={count}></progress>
    {#if searching}
      <input class="ui-input mt-2 w-full" type="search" bind:this={searchField} bind:value={query}
        aria-label="Filter by file path" placeholder="Filter by file path" onkeydown={event => {
          if (event.key !== "Escape" || event.isComposing) return;
          event.preventDefault();
          void toggleSearch();
        }} />
    {/if}
    {#if unreviewed}
      <Button variant="quiet" class="mt-2 inline-flex w-auto items-center gap-1 bg-selection px-2 text-[12px] text-accent"
        onclick={() => { unreviewed = false; }}>Unreviewed only <Icon icon={x} class="size-3" aria-hidden="true" /></Button>
    {/if}
  {/if}
  {@render children?.()}
</header>
{#if visible.size}
  <ReviewFileTree {...tree} groups={visible} />
{:else if count}
  <div class="p-4 text-center">
    <p role="status" class="mt-0 text-muted">{query.trim() ? "No matching files" : "All files reviewed"}</p>
    <Button aria-label="Clear file filters" onclick={() => {
      query = "";
      unreviewed = false;
      searchButton?.focus();
    }}>Clear filters</Button>
  </div>
{/if}
