<script lang="ts">
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import chevronDown from "@iconify-icons/lucide/chevron-down";
import chevronUp from "@iconify-icons/lucide/chevron-up";
import copy from "@iconify-icons/lucide/copy";
import minus from "@iconify-icons/lucide/minus";
import square from "@iconify-icons/lucide/square";
import x from "@iconify-icons/lucide/x";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type Snippet, onMount } from "svelte";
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
let maximized = $state(false);
const maximizeAction = $derived(maximized ? "Restore window" : "Maximize window");
const maximizeIcon = chrome === "linux" ? chevronUp : square;
const restoreIcon = chrome === "linux" ? chevronDown : copy;
let error = $state("");

async function refreshMaximized(): Promise<void> {
  if (chrome !== "windows" && chrome !== "linux") return;

  try {
    maximized = await getCurrentWindow().isMaximized();
  } catch {
    // Window state can become unavailable while its webview is closing.
  }
}

onMount(() => {
  void refreshMaximized();
});

async function controlWindow(action: "minimize" | "toggleMaximize" | "close"): Promise<void> {
  try {
    await getCurrentWindow()[action]();
    error = "";
  } catch {
    error = "Could not change the window state.";
  }
}
</script>

<svelte:window onresize={refreshMaximized} />

<header class="relative z-6 col-span-full row-start-1 flex min-w-0 items-center gap-1 select-none"
  class:macos={chrome === "macos"} class:windows={chrome === "windows"}
  aria-label="Window title bar" data-window-chrome={chrome} data-tauri-drag-region>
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
        <Button variant="quiet" aria-label={maximizeAction} title={maximizeAction} onclick={() => controlWindow("toggleMaximize")}>
          <Icon icon={maximized ? restoreIcon : maximizeIcon} class="caption-icon" aria-hidden="true" />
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
  header { padding-inline: 12px; gap: 6px; }
  .macos { padding-inline-start: 86px; }
  header :global(.sidebar-toggle) { --ui-icon-size: 18px; width: 30px; height: 30px; min-height: 30px; }
  .macos :global(.sidebar-toggle) { width: 26px; height: 26px; min-height: 26px; }
  .caption :global(button) { width: 28px; height: 28px; min-height: 28px; }
  .windows { padding-inline-end: 0; }
  .windows .caption :global(button) { width: 46px; height: 100%; border-radius: 0; }
  .windows .caption :global(.close-window:hover) { background: var(--ui-removed); color: var(--ui-removed-ink); }
  .gnome :global(button) { border-radius: 50%; }
  .gnome :global(button:not(:hover, :active)) { background: var(--ui-group); }
  .caption :global(.caption-icon) { display: block; width: 12px; height: 12px; }
</style>
