<script lang="ts">
import type { Project } from "./revisions.js";
import { tick } from "svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  project: Project;
  checkout: string;
  checkoutLabel(path: string): string;
  busy: boolean;
  onselect(path: string): void;
}
/* eslint-enable @stylistic/key-spacing */

const { project, checkout, checkoutLabel, busy, onselect }: Properties = $props();
const branch = $derived(project.worktrees.find(worktree => worktree.path === checkout)?.branch ?? "Detached HEAD");
let open = $state(false);
let picker: HTMLDivElement;
let trigger: HTMLButtonElement;
let options: HTMLDivElement;

function dismissOutside(event: PointerEvent): void {
  if (open && event.target instanceof globalThis.Node && !picker.contains(event.target)) open = false;
}

function toggle(): void {
  if (busy) return;

  open = !open;
  trigger.focus();
}

function close(): void {
  open = false;
  trigger.focus();
}

async function navigate(event: KeyboardEvent): Promise<void> {
  if (!(event.target instanceof globalThis.Node) || !picker.contains(event.target)) return;

  if (event.key === "Escape" && open) {
    event.preventDefault();
    close();
    return;
  }
  if (busy) return;
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;

  event.preventDefault();
  open = true;
  await tick();
  if (!open) return;

  const buttons = [...options.querySelectorAll("button")];
  const focused = buttons.findIndex(button => button.matches(":focus"));
  const step = event.key === "ArrowDown" ? 1 : -1;
  const next = focused === -1
    ? buttons.find(button => button.getAttribute("aria-current") === "true") ?? buttons[0]
    : buttons[(focused + buttons.length + step) % buttons.length];
  next?.focus();
}
</script>

<svelte:window onpointerdown={dismissOutside} onkeydown={navigate} />

<div class="relative min-w-0 wrap-toolbar:static" bind:this={picker} role="group" aria-label="Worktree selection"
  onfocusout={event => {
    // Some webviews blur the trigger when pressing an option without focusing it.
    if (event.relatedTarget instanceof globalThis.Node && !picker.contains(event.relatedTarget)) open = false;
  }}>
  <button id="worktree-picker" class="control workspace-button flex max-w-[min(20rem,28vw)] items-center gap-[0.35rem]
    hover:bg-selection aria-expanded:border-accent aria-expanded:bg-selection aria-disabled:cursor-default aria-disabled:opacity-[0.58]"
    type="button" aria-label={`Worktree: ${ branch }`} aria-expanded={open} aria-controls="worktree-options"
    aria-disabled={busy} title={checkout} bind:this={trigger} onclick={toggle}>
    <span class="truncate">{branch}</span>
    <svg class={["size-3.5 flex-none stroke-muted stroke-[1.4]", open && "rotate-180"]} aria-hidden="true" viewBox="0 0 16 16" fill="none">
      <path d="m4 6 4 4 4-4" />
    </svg>
  </button>
  <div id="worktree-options" role="group" aria-labelledby="worktrees-label" hidden={!open} bind:this={options}
    class="absolute start-0 top-full z-1 mt-[0.45rem] box-border max-h-[min(22rem,60vh)] w-[22rem]
      max-w-[calc(100vw_-_var(--projects-width)_-_var(--project-name-max-width)_-_4rem)] overflow-auto
      rounded-[7px] border border-divider bg-surface p-[0.28rem] shadow-lg
      wrap-toolbar:start-[0.9rem] wrap-toolbar:w-[calc(100%-1.8rem)] wrap-toolbar:max-w-[22rem]">
    <div id="worktrees-label" class="px-[0.52rem] pt-[0.2rem] pb-[0.25rem] text-[0.8rem] text-muted">Worktrees</div>
    {#each project.worktrees as worktree (worktree.path)}
      <button class="control workspace-button flex w-full items-center gap-[0.45rem] border-transparent bg-transparent text-start
        enabled:hover:bg-toolbar aria-current:bg-selection aria-current:text-accent"
        type="button" title={worktree.path} aria-current={worktree.path === checkout ? "true" : undefined} disabled={busy}
        onclick={() => {
          close();
          onselect(worktree.path);
        }}>
        <span class="min-w-0 flex-1">
          <span class="flex items-baseline gap-[0.4rem]">
            <strong class="truncate">{worktree.branch ?? "Detached HEAD"}</strong>
            {#if worktree.path === project.mainCheckout}
              <small class="shrink-0 text-[0.75rem] text-muted">Main checkout</small>
            {/if}
          </span>
          <small class="block truncate text-[0.85rem] text-muted">{checkoutLabel(worktree.path)}</small>
        </span>
        {#if worktree.path === checkout}
          <svg class="toolbar-icon flex-none" aria-hidden="true" viewBox="0 0 16 16" fill="none"><path d="m3 8 3 3 7-7" /></svg>
        {/if}
      </button>
    {/each}
  </div>
</div>
