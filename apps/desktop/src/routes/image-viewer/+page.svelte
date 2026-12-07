<script lang="ts">
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { onMount } from "svelte";
import { fileName } from "../../lib/file-details.js";
import ImageCanvas from "../../lib/image-canvas.svelte";
import ImageVersions from "../../lib/image-versions.svelte";
import {
  type ImageLayout,
  type ImageSide,
  type ImageViewerData,
  availableImageSide,
  defaultImageReveal,
  hasImagePair,
  imageLayoutChoices,
} from "../../lib/image-viewer.js";
import { watchTheme } from "../../lib/theme.js";
import Picker from "../../lib/ui/picker.svelte";

let data = $state.raw<ImageViewerData>();
let layout = $state<ImageLayout>("focus");
let side = $state<ImageSide>("after");
let reveal = $state(defaultImageReveal);
let viewerError = $state("");

const file = $derived(data?.details.after ?? data?.details.before);
const comparing = $derived(!!data && hasImagePair(data.details));

onMount(() => {
  void invoke<ImageViewerData>("read_image_viewer").then((result) => {
    side = availableImageSide(result.details, result.options.side);
    layout = hasImagePair(result.details) ? result.options.layout : "focus";
    reveal = result.options.reveal;
    data = result;
  }, (error: unknown) => {
    viewerError = String(error);
  });
});

$effect(() => watchTheme(data?.options.theme ?? "system"));

async function handleEscape(event: KeyboardEvent): Promise<void> {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  try {
    await getCurrentWindow().close();
  } catch (error) {
    viewerError = String(error);
  }
}
</script>

<svelte:window onkeydown={handleEscape} />

<main class="flex h-dvh min-h-0 flex-col overflow-hidden" aria-label="Image viewer">
  {#if data && file}
    <header class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-be border-divider bg-surface px-3 py-2">
      <div class="min-w-0">
        <h1 class="m-0 truncate text-[1rem]" title={file.path}>{fileName(file.path)}</h1>
        <p class="m-0 truncate font-mono text-[0.85rem] text-muted" title={file.path}>{file.path}</p>
      </div>
      {#if comparing}
        <Picker id="viewer-layout" label="Image layout" value={layout} groups={imageLayoutChoices}
          onselect={value => { layout = value as ImageLayout; }} />
      {/if}
    </header>
    {#if layout === "focus" && comparing}
      <div class="flex shrink-0 justify-center border-be border-divider bg-toolbar px-3 py-1.5">
        <ImageVersions {side} onselect={version => { side = version; }} />
      </div>
    {/if}
    <ImageCanvas details={data.details} {layout} {side} bind:reveal expanded />
    <footer class="flex shrink-0 flex-wrap justify-between gap-x-3 border-bs border-divider bg-surface px-3 py-1.5 text-[0.85rem] text-muted">
      <span>{layout === "side-by-side" ? "Zoom and pan are linked" : layout === "swipe" ? "Drag the divider to compare" : ""}</span>
      <span>Scroll to zoom · Drag to pan · Esc to close</span>
    </footer>
  {:else if !viewerError}
    <p class="m-0 p-3 text-muted" role="status">Loading image…</p>
  {/if}
  {#if viewerError}<p class="m-0 p-3 wrap-anywhere text-removed-ink" role="alert">{viewerError}</p>{/if}
</main>
