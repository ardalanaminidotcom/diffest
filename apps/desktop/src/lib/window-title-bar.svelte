<script lang="ts">
import type { Snippet } from "svelte";
import chevronDown from "@iconify-icons/lucide/chevron-down";
import chevronUp from "@iconify-icons/lucide/chevron-up";
import minus from "@iconify-icons/lucide/minus";
import square from "@iconify-icons/lucide/square";
import x from "@iconify-icons/lucide/x";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Button from "./ui/button.svelte";

type Chrome = "macos" | "windows" | "gnome" | "linux";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  projects: Snippet;
  files: Snippet;
}
/* eslint-enable @stylistic/key-spacing */

const { projects, files }: Properties = $props();
const chrome = (globalThis as typeof globalThis & { diffestWindowChrome?: Chrome; }).diffestWindowChrome;
const controls = chrome && chrome !== "macos";
let error = $state("");

async function controlWindow(action: "minimize" | "toggleMaximize" | "close"): Promise<void> {
  try {
    await getCurrentWindow()[action]();
    error = "";
  }
  catch {
    error = "Could not change the window state.";
  }
}
</script>

<header class="relative z-6 col-span-full row-start-1 flex min-w-0 items-center gap-1 select-none"
  class:macos={chrome === "macos"} class:windows={chrome === "windows"}
  aria-label="Window title bar" data-tauri-drag-region>
  {@render projects()}
  <span class="shrink-0 font-[650] [.windows_&]:[app-region:drag]" data-tauri-drag-region>Diffest</span>
  <div class="h-full min-w-0 flex-1 [.windows_&]:[app-region:drag]" data-tauri-drag-region></div>
  {@render files()}
  {#if controls}
    <div class="caption flex h-full items-center" class:gnome={chrome === "gnome"}>
      {#if chrome !== "gnome"}
        <Button variant="quiet" aria-label="Minimize window" title="Minimize window" onclick={() => controlWindow("minimize")}>
          <Icon icon={chrome === "linux" ? chevronDown : minus} class="caption-icon" aria-hidden="true" />
        </Button>
        <Button variant="quiet" aria-label="Maximize or restore window" title="Maximize or restore window" onclick={() => controlWindow("toggleMaximize")}>
          <Icon icon={chrome === "linux" ? chevronUp : square} class="caption-icon" aria-hidden="true" />
        </Button>
      {/if}
      <Button variant="quiet" class="close-window" aria-label="Close window" title="Close window" onclick={() => controlWindow("close")}>
        <Icon icon={x} class="caption-icon" aria-hidden="true" />
      </Button>
    </div>
  {/if}
  {#if error}
    <p role="alert" class="absolute end-2 top-full m-0 rounded-md border border-divider bg-surface px-2 py-1 text-removed-ink">{error}</p>
  {/if}
</header>

<style>
  header { padding-inline: 7px; }
  .macos { padding-inline-start: 80px; }
  .windows { padding-inline-end: 0; }
  .windows .caption :global(button) { width: 46px; height: 100%; border-radius: 0; }
  .windows .caption :global(.close-window:hover) { background: #c42b1c; color: white; }
  .gnome :global(button) { width: 28px; height: 28px; min-height: 28px; border-radius: 50%; background: var(--ui-group); }
  .caption :global(.caption-icon) { display: block; width: 12px; height: 12px; }
</style>
