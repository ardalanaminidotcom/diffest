<script lang="ts">
import { type FileDetails, isImageVersion } from "./file-details.js";
import FileVersion from "./file-version.svelte";
import ImageCanvas from "./image-canvas.svelte";
import ImageVersions from "./image-versions.svelte";
import { type ImageLayout, type ImageSide, defaultImageReveal, hasImagePair, imageSideLabels } from "./image-viewer.js";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  details: FileDetails;
  layout?: ImageLayout;
  side?: ImageSide;
  reveal?: number;
  onside?(side: ImageSide): void;
  onopen?(layout: ImageLayout, side: ImageSide): void;
}
/* eslint-enable @stylistic/key-spacing */

let {
  details, layout = "side-by-side", side = "after", reveal = $bindable(defaultImageReveal), onside, onopen,
}: Properties = $props();
const comparing = $derived(hasImagePair(details));
</script>

<section aria-label={isImageVersion(details.before) || isImageVersion(details.after) ? "Image comparison" : "File comparison"}
  class="p-3">
  {#if comparing && layout === "swipe"}
    <ImageCanvas {details} {layout} {side} bind:reveal {onopen} />
  {:else if comparing && layout === "focus"}
    {#if onside}
      <div class="mb-2 flex justify-center"><ImageVersions {side} onselect={onside} /></div>
    {/if}
    {#key details[side]}
      <FileVersion label={imageSideLabels[side]} version={details[side]} onopen={onopen && (() => onopen("focus", side))} />
    {/key}
  {:else}
    <div class={["grid items-start gap-[0.65rem]", comparing ? "grid-cols-2" : "grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))]"]}>
      {#key details.before}
        <FileVersion label="Before" version={details.before} onopen={onopen && (() => onopen("focus", "before"))} />
      {/key}
      {#key details.after}
        <FileVersion label="After" version={details.after} onopen={onopen && (() => onopen("focus", "after"))} />
      {/key}
    </div>
  {/if}
</section>
