<script lang="ts">
import type { Sidebar } from "./sidebar.svelte.js";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import pin from "@iconify-icons/lucide/pin";
import x from "@iconify-icons/lucide/x";
import { type Snippet, onDestroy } from "svelte";
import Button from "./ui/button.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  sidebar: Sidebar;
  children: Snippet;
}
/* eslint-enable @stylistic/key-spacing */

const { sidebar, children }: Properties = $props();
let panel: HTMLElement;
let overlay = $state(false);

// Leave the panel in its floating position while it fades out. Docking restores the grid track.
$effect.pre(() => {
  if (sidebar.floating || sidebar.docked) overlay = sidebar.floating;
});

function dismissOutside(event: Event): void {
  if (!sidebar.floating) return;
  const path = event.composedPath();
  if (path.includes(panel)) return;
  if (sidebar.button && path.includes(sidebar.button)) return;
  sidebar.dismiss();
}

function close(): void {
  sidebar.dismiss();
  sidebar.button?.focus({ preventScroll: true });
}

onDestroy(() => sidebar.dismiss());
</script>

<svelte:window onpointerdown={dismissOutside} onfocusin={dismissOutside} onkeydown={event => {
  if (sidebar.floating && event.key === "Escape" && !event.defaultPrevented) close();
}} />

<div class={["min-h-0 min-w-0 overflow-clip",
  sidebar.projects ? "col-start-1 row-[2/-1]" : "col-start-2 row-start-1 flex justify-end"]}>
  <aside id={sidebar.id} aria-label={sidebar.projects ? "Projects" : "File sidebar"}
    bind:this={panel} inert={!sidebar.visible} class:floating={overlay}
    onpointerenter={() => sidebar.cancel()} onpointerleave={() => sidebar.leave()}
    onpointerdown={() => sidebar.keep()} onfocusin={() => sidebar.keep()}>
    {#if overlay}
      <header class="flex shrink-0 items-center gap-1 py-2 ps-5 pe-3">
        <strong class="me-auto text-[14px]">{sidebar.projects ? "Projects" : "Review"}</strong>
        {#if !sidebar.compact}
          {@const label = sidebar.projects ? "Keep projects open" : "Keep files open"}
          <Button variant="quiet" aria-label={label} title={label} onclick={() => sidebar.toggle()}>
            <Icon icon={pin} class="ui-icon" aria-hidden="true" />
          </Button>
        {/if}
        <Button variant="quiet" aria-label="Close sidebar" title="Close sidebar" onclick={close}>
          <Icon icon={x} class="ui-icon" aria-hidden="true" />
        </Button>
      </header>
    {/if}
    {@render children()}
  </aside>
</div>

<style>
  aside {
    container: sidebar / inline-size;
    box-sizing: border-box;
    display: flex;
    flex: none;
    flex-direction: column;
    height: 100%;
    overscroll-behavior: contain;
  }
  #projects {
    width: var(--projects-width);
    border-right: 1px solid var(--ui-divider);
    background: var(--ui-projects);
  }
  #changed-files {
    width: var(--files-width);
    overflow: auto;
    overscroll-behavior-y: none;
    border-left: 1px solid var(--ui-divider);
    background: var(--ui-surface);
  }
  #projects.floating, #changed-files.floating {
    position: fixed;
    z-index: 10;
    inset-block: calc(var(--ui-title-bar-height) + 4px) 8px;
    height: auto;
    width: min(304px, 100vw - 16px);
    left: 8px;
    border: 1px solid var(--ui-divider);
    border-radius: 16px;
    background: transparent;
    box-shadow: var(--ui-shadow);
    isolation: isolate;
  }
  #changed-files.floating {
    left: auto;
    right: 8px;
    width: min(326px, 100vw - 16px);
  }
  /* Keep viewport-positioned picker menus out of the filter's containing block. */
  .floating::before {
    content: "";
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    background: var(--ui-glass);
    backdrop-filter: blur(28px) saturate(150%);
  }
  .floating[inert] { visibility: hidden; }
  @media (prefers-reduced-motion: no-preference) {
    .floating {
      transition: opacity 160ms, translate 240ms var(--ease-sidebar), visibility 160ms;
    }
    .floating[inert] { opacity: 0; translate: var(--offset) 0; transition-duration: 160ms; }
    @keyframes reveal {
      from { opacity: 0; translate: var(--offset) 0; }
    }
    .floating:not([inert]) { animation: reveal 240ms var(--ease-sidebar); }
    #projects { --offset: -40px; }
    #changed-files { --offset: 40px; }
  }
</style>
