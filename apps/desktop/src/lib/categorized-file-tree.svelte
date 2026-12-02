<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { FileGroups } from "./category-settings.js";
import type { PatchSummary } from "./patch.js";
import type { Snippet } from "svelte";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import chevronRight from "@iconify-icons/lucide/chevron-right";

interface Properties {
  groups: FileGroups;
  patchSummaries: PatchSummary[];
  entry: Snippet<[number]>;
}

let { groups, patchSummaries, entry }: Properties = $props();

function categoryLineCounts(subgroups: Iterable<number[]>): Pick<PatchSummary, "added" | "removed"> {
  const totals = {
    added  : 0,
    removed: 0,
  };
  for (const files of subgroups) {
    for (const index of files) {
      totals.added += patchSummaries[index].added;
      totals.removed += patchSummaries[index].removed;
    }
  }
  return totals;
}
</script>

<nav aria-label="Changed files" class="grid gap-2.5 px-2 pt-2.5 pb-3">
  {#each groups as [category, subgroups] (category)}
    {@const { added, removed } = categoryLineCounts(subgroups.values())}
    <details class="group" open>
      <summary class="flex cursor-pointer items-center gap-1.5 rounded-[5px] bg-group px-1.5 py-1.5
        text-[0.92rem] font-[700] wrap-anywhere text-foreground hover:bg-hover [&::-webkit-details-marker]:hidden"
        aria-label={`${ category }, lines removed ${ removed }, lines added ${ added }`}>
        <Icon icon={chevronRight} class="ui-icon size-[14px] group-open:rotate-90" aria-hidden="true" />
        <span class="min-w-0">{category}</span>
        {#if added || removed}
          <span class="ms-auto flex flex-none gap-[0.3rem] font-mono text-[0.75rem]/[normal]" aria-hidden="true">
            {#if removed}<span class="text-removed-ink">-{removed.toLocaleString("en")}</span>{/if}
            {#if added}<span class="text-added-ink">+{added.toLocaleString("en")}</span>{/if}
          </span>
        {/if}
      </summary>
      <div class="grid gap-[0.12rem]">
        {#each subgroups as [subcategory, files] (subcategory)}
          {#if subcategory}
            <details class="group/subcategory ms-2 mt-0.5" open>
              <summary class="flex cursor-pointer items-center gap-1 rounded-sm px-0.5 py-1 text-[0.88rem] font-[650]
                wrap-anywhere text-muted hover:bg-hover [&::-webkit-details-marker]:hidden">
                <Icon icon={chevronRight} class="ui-icon size-[14px] group-open/subcategory:rotate-90" aria-hidden="true" />
                {subcategory}
              </summary>
              <div class="ms-2 grid gap-0.5 border-s border-divider ps-1">
                {#each files as index (index)}
                  {@render entry(index)}
                {/each}
              </div>
            </details>
          {:else}
            <div class="ms-2 mt-0.5 grid gap-0.5">
              {#each files as index (index)}
                {@render entry(index)}
              {/each}
            </div>
          {/if}
        {/each}
      </div>
    </details>
  {/each}
</nav>
