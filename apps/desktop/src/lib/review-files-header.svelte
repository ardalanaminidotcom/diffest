<script lang="ts">
import type { Snippet } from "svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  count: number;
  viewed: number;
  status: string;
  lineTotals: {
    added: number;
    removed: number;
  };
  children?: Snippet;
}
/* eslint-enable @stylistic/key-spacing */

const { count, viewed, status, lineTotals, children }: Properties = $props();
</script>

<header class="sticky top-0 z-1 border-be border-divider bg-surface px-3 pt-3 pb-2">
  <div class="flex items-center gap-[0.4rem]">
    <strong>Files <span class="font-normal text-muted">{count}</span></strong>
    {#if lineTotals.added || lineTotals.removed}
      <span class="ms-auto flex min-w-8 shrink-0 justify-end gap-[0.3rem] font-mono text-[0.75rem]/[normal] tabular-nums compact:gap-[0.16rem]" role="group"
        aria-label={`Total lines added ${ lineTotals.added }, lines removed ${ lineTotals.removed }`}>
        {#if lineTotals.added}<span class="text-added-ink" aria-hidden="true">+{lineTotals.added.toLocaleString("en")}</span>{/if}
        {#if lineTotals.removed}<span class="text-removed-ink" aria-hidden="true">-{lineTotals.removed.toLocaleString("en")}</span>{/if}
      </span>
    {/if}
  </div>
  {#if status}
    <p id="review-progress" class="m-0 mt-0.5 text-[0.85rem] text-muted" role="status">{status}</p>
  {/if}
  {#if count}
    <progress class="mbs-[0.4rem] mbe-[0.2rem] block h-[0.2rem] w-full appearance-none overflow-hidden rounded-xs border-0 bg-divider
      [&::-webkit-progress-bar]:bg-divider [&::-webkit-progress-value]:bg-accent [&::-moz-progress-bar]:bg-accent"
      aria-label="Review progress" value={viewed} max={count}></progress>
  {/if}
  {@render children?.()}
</header>
