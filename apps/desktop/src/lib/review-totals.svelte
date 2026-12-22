<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  count: number;
  added?: number;
  removed?: number;
}
/* eslint-enable @stylistic/key-spacing */

const { count, added, removed }: Properties = $props();
</script>

<strong class="me-auto text-[14px] whitespace-nowrap">
  Files <span class="text-[12px] font-normal text-muted">{count.toLocaleString("en")}</span>
</strong>
{#if added !== undefined && removed !== undefined && (added || removed)}
  <span class="flex gap-1.5 font-mono text-[12px] font-semibold tabular-nums" role="group"
    aria-label={`Total lines added ${ added }, lines removed ${ removed }`}>
    {#if added}<span class="text-added-ink" aria-hidden="true">+{added.toLocaleString("en")}</span>{/if}
    {#if removed}<span class="text-removed-ink" aria-hidden="true">-{removed.toLocaleString("en")}</span>{/if}
  </span>
{/if}
