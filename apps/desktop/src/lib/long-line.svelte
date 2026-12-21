<script lang="ts">
import type { DiffLayout, LongLine } from "./revisions.js";
import { invoke } from "@tauri-apps/api/core";
import { onMount, tick } from "svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  line: LongLine;
  path: string;
  patchKey: string;
  layout: DiffLayout;
}
/* eslint-enable @stylistic/key-spacing */

const { line, path, patchKey, layout }: Properties = $props();
const added = $derived(line.prefix === "+");
const removed = $derived(line.prefix === "-");
let viewport: HTMLElement;
let start = $state(0);
let fragments = $state.raw<string[]>([]);
let message = $state("");
let reading = false;

async function read(index: number): Promise<string> {
  const { text } = await invoke<{ text: string; }>("read_patch_page", {
    key : patchKey,
    page: line.start + index,
  });
  return (index === 0 ? text.slice(1) : text).replace(/\r?\n$/u, "");
}

// Keep the width within browser layout limits. Shift a measured span at a
// time so multi-byte text, tabs and proportional glyphs keep their positions.
async function update(): Promise<void> {
  if (reading || !viewport) return;
  const { scrollLeft, scrollWidth, clientWidth } = viewport;
  const ahead = clientWidth * 2;
  const forward = scrollLeft + ahead >= scrollWidth && start + fragments.length < line.count;
  const backward = scrollLeft <= clientWidth && start > 0;
  if (!forward && !backward) return;
  reading = true;
  try {
    const next = await read(forward ? start + fragments.length : start - 1);
    if (!viewport) return;
    const windowSize = 3;
    const full = fragments.length === windowSize;
    if (forward) {
      const removedWidth = full ? viewport.firstElementChild?.getBoundingClientRect().width ?? 0 : 0;
      if (full) start++;
      fragments = [...fragments.slice(full ? 1 : 0), next];
      await tick();
      if (viewport && removedWidth) viewport.scrollLeft -= removedWidth;
    } else {
      start--;
      fragments = [next, ...fragments.slice(0, windowSize - 1)];
      await tick();
      if (viewport) viewport.scrollLeft += viewport.firstElementChild?.getBoundingClientRect().width ?? 0;
    }
  } catch (error) {
    message = String(error);
  } finally {
    reading = false;
  }
}

onMount(() => {
  const initial = Math.min(2, line.count);
  void Promise.all(Array.from({ length: initial }, (_, index) => read(index))).then(
    (texts) => {
      fragments = texts;
    },
    (error: unknown) => {
      message = String(error);
    },
  );
});
</script>

<div class={["flex min-w-0 font-diff text-[0.85rem]", added && "bg-added", removed && "bg-removed",
  layout === "split" && (added || removed) && "w-1/2", layout === "split" && added && "ms-auto"]}>
  <span class="min-w-16 px-2 text-end text-muted select-none">{line.number} {line.prefix}</span>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (Allow keyboard scrolling along the line.) -->
  <div bind:this={viewport} class="min-w-0 flex-1 overflow-x-auto whitespace-pre [overflow-anchor:none]"
    role="region" aria-label={`Line ${ line.number } of ${ path }`} tabindex="0" onscroll={() => void update()}>
    {#each fragments as fragment, index (start + index)}<span>{fragment}</span>{/each}
  </div>
</div>
{#if message}<p class="m-0 text-removed-ink" role="alert">{message}</p>{/if}
