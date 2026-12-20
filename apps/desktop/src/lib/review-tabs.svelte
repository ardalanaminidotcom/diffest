<script module lang="ts">
import type { ReviewTab } from "./revisions.js";

export type ReviewMode = ReviewTab | "pulls";
</script>

<script lang="ts">
import { selectionIndex } from "./selection-index.js";
import Button from "./ui/button.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  mode: ReviewMode;
  busy: boolean;
  supportsPulls: boolean;
  onselect(mode: ReviewMode): void;
}
/* eslint-enable @stylistic/key-spacing */

const { mode, busy, supportsPulls, onselect }: Properties = $props();
const tabs = [
  {
    id   : "worktree",
    label: "Worktree",
  },
  {
    id   : "commit",
    label: "Commit",
  },
  {
    id   : "range",
    label: "Range",
  },
  {
    id   : "pulls",
    label: "PRs",
  },
] as const;
const shown = $derived(supportsPulls ? tabs : tabs.slice(0, -1));
let tabList: HTMLDivElement;

function moveTab(event: KeyboardEvent, index: number): void {
  if (busy || event.key === "ArrowUp" || event.key === "ArrowDown") return;
  const next = selectionIndex(event, index, shown.length);
  if (next === null) return;

  const item = shown[next];
  if (!item) return;

  tabList.querySelector<HTMLButtonElement>(`#review-tab-${ item.id }`)?.focus();
  onselect(item.id);
}
</script>

<div class="mx-[9px] flex shrink-0 gap-[2px] py-[6px] @max-[259px]/sidebar:mx-[5px] @max-[259px]/sidebar:gap-0"
  role="tablist" aria-label="Review mode" bind:this={tabList}>
  {#each shown as item, index (item.id)}
    <Button variant="tab" class="min-w-max flex-1 text-[12px] leading-[16px]
      @max-[259px]/sidebar:flex-auto @max-[259px]/sidebar:text-[11.5px] @max-[259px]/sidebar:tracking-[-0.02em]"
      id={`review-tab-${ item.id }`} role="tab" aria-controls={`review-panel-${ item.id }`}
      aria-selected={mode === item.id} tabindex={mode === item.id ? 0 : -1} aria-disabled={busy}
      onclick={() => { if (!busy) onselect(item.id); }} onkeydown={event => moveTab(event, index)}>
      {item.label}
    </Button>
  {/each}
</div>
