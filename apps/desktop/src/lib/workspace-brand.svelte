<script lang="ts">
import desktopPackage from "../../package.json" with { type: "json" };

const { showVersion = false }: { showVersion?: boolean; } = $props();
</script>

<span class="flex items-center gap-[0.45rem] font-bold">
  <svg class="size-5 shrink-0 stroke-accent stroke-[1.4]" aria-hidden="true" viewBox="0 0 18 18" fill="none"><rect x="1.5" y="1.5" width="15" height="15" rx="3" /><path d="M6 7h6M9 4v6m-3 3h6" /></svg>
  <span class="wrap-anywhere">
    Diffest{#if showVersion}{" "}<small class="ms-0.5 text-[0.85rem] font-normal text-muted">v{desktopPackage.version}</small>{/if}
  </span>
</span>
