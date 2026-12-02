<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { FileGroups, FileSidebarLayout } from "./category-settings.js";
import type { PatchSummary } from "./patch.js";
import type { Snippet } from "svelte";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import chevronRight from "@iconify-icons/lucide/chevron-right";
import folder from "@iconify-icons/lucide/folder";
import folderOpen from "@iconify-icons/lucide/folder-open";
import { type Directory, directoryTree } from "./file-hierarchy.js";
import ViewedCheckbox from "./ui/viewed-checkbox.svelte";

interface Properties {
  groups: FileGroups;
  paths: string[];
  layout: FileSidebarLayout;
  patchSummaries: PatchSummary[];
  viewed: ReadonlySet<number>;
  disabled: boolean;
  entry: Snippet<[number]>;
  onreview(indices: number[], checked: boolean): void;
}

let { groups, paths, layout, patchSummaries, viewed, disabled, entry, onreview }: Properties = $props();

function lineCounts(indices: number[]): Pick<PatchSummary, "added" | "removed"> {
  const totals = {
    added  : 0,
    removed: 0,
  };
  for (const index of indices) {
    totals.added += patchSummaries[index].added;
    totals.removed += patchSummaries[index].removed;
  }
  return totals;
}
</script>

{#snippet totals(added: number, removed: number)}
  {#if added || removed}
    <span class="ms-auto flex flex-none gap-[0.3rem] font-mono text-[0.75rem]/[normal] tabular-nums">
      {#if removed}<span class="text-removed-ink">-{removed.toLocaleString("en")}</span>{/if}
      {#if added}<span class="text-added-ink">+{added.toLocaleString("en")}</span>{/if}
    </span>
  {/if}
{/snippet}

{#snippet groupCheckbox(indices: number[], label: string)}
  {@const viewedCount = indices.filter(index => viewed.has(index)).length}
  <span class="relative z-1 col-start-1 row-start-1 me-1.5 flex self-center justify-self-end">
    <ViewedCheckbox {label} checked={viewedCount === indices.length}
      mixed={viewedCount > 0 && viewedCount < indices.length} {disabled}
      onchange={checked => onreview(indices, checked)} />
  </span>
{/snippet}

{#snippet hierarchy(directory: Directory, groupLabel: string, parent: string)}
  {#each directory.folders as [name, child] (name)}
    {@const path = parent ? `${ parent }/${ name }` : name}
    {@const { added, removed } = lineCounts(child.descendants)}
    <div class="grid min-w-0 grid-cols-1 grid-rows-[auto_auto]">
      {@render groupCheckbox(child.descendants, `folder ${ path } in ${ groupLabel }`)}
      <details class="col-start-1 row-span-2 row-start-1 grid min-w-0 grid-rows-subgrid
        [&[open]>summary>.closed-folder-icon]:hidden [&:not([open])>summary>.open-folder-icon]:hidden" open>
        <summary class="flex min-h-(--ui-control-height) cursor-pointer items-center gap-1
          rounded-(--ui-control-radius) ps-1 pe-7 text-[0.88rem] font-[650] hover:bg-hover [&::-webkit-details-marker]:hidden" title={path}>
          <Icon icon={folder} class="ui-icon closed-folder-icon text-muted" aria-hidden="true" />
          <Icon icon={folderOpen} class="ui-icon open-folder-icon text-muted" aria-hidden="true" />
          <span class="min-w-0 truncate">{name}</span>
          {@render totals(added, removed)}
        </summary>
        <div class="ms-2 grid gap-0.5 border-s border-divider ps-1">
          {@render hierarchy(child, groupLabel, path)}
        </div>
      </details>
    </div>
  {/each}
  {#each directory.files as index (index)}
    {@render entry(index)}
  {/each}
{/snippet}

{#snippet entries(files: number[], groupLabel: string)}
  {#if layout === "hierarchy"}
    {@render hierarchy(directoryTree(paths, files), groupLabel, "")}
  {:else}
    {#each files as index (index)}
      {@render entry(index)}
    {/each}
  {/if}
{/snippet}

<nav aria-label="Changed files" class="isolate grid gap-2.5 px-2 pt-2.5 pb-3">
  {#each groups as [category, subgroups] (category)}
    {@const indices = [...subgroups.values()].flat()}
    {@const { added, removed } = lineCounts(indices)}
    <div class="grid min-w-0 grid-cols-1 grid-rows-[auto_auto]">
      {@render groupCheckbox(indices, category)}
      <details class="group col-start-1 row-span-2 row-start-1 grid min-w-0 grid-rows-subgrid" open>
        <summary class="flex min-h-(--ui-control-height) cursor-pointer items-center gap-1.5 rounded-(--ui-control-radius)
          bg-group py-1 ps-1.5 pe-7 text-[0.92rem] font-[700] wrap-anywhere text-foreground hover:bg-hover [&::-webkit-details-marker]:hidden"
          aria-label={`${ category }, lines removed ${ removed }, lines added ${ added }`}>
          <Icon icon={chevronRight} class="ui-icon size-[14px] group-open:rotate-90" aria-hidden="true" />
          <span class="min-w-0">{category}</span>
          {@render totals(added, removed)}
        </summary>
        <div class="grid gap-[0.12rem]">
          {#each subgroups as [subcategory, files] (subcategory)}
            {#if subcategory}
              {@const name = `${ category } / ${ subcategory }`}
              {@const { added: subgroupAdded, removed: subgroupRemoved } = lineCounts(files)}
              <div class="ms-2 mt-0.5 grid min-w-0 grid-cols-1 grid-rows-[auto_auto]">
                {@render groupCheckbox(files, name)}
                <details class="group/subcategory col-start-1 row-span-2 row-start-1 grid min-w-0 grid-rows-subgrid" open>
                  <summary class="flex min-h-(--ui-control-height) cursor-pointer items-center gap-1 rounded-(--ui-control-radius)
                    py-1 ps-0.5 pe-7 text-[0.88rem] font-[650] wrap-anywhere text-muted hover:bg-hover [&::-webkit-details-marker]:hidden">
                    <Icon icon={chevronRight} class="ui-icon size-[14px] group-open/subcategory:rotate-90" aria-hidden="true" />
                    <span class="min-w-0">{subcategory}</span>
                    {#if layout === "hierarchy"}{@render totals(subgroupAdded, subgroupRemoved)}{/if}
                  </summary>
                  <div class="ms-2 grid gap-0.5 border-s border-divider ps-1">
                    {@render entries(files, name)}
                  </div>
                </details>
              </div>
            {:else}
              <div class="ms-2 mt-0.5 grid gap-0.5">
                {@render entries(files, category)}
              </div>
            {/if}
          {/each}
        </div>
      </details>
    </div>
  {/each}
</nav>
