<script lang="ts">
import { type ImageSide, imageSideLabels, imageSides } from "./image-viewer.js";
import Button from "./ui/button.svelte";

const { side, onselect }: {
  side: ImageSide;
  onselect(side: ImageSide): void;
} = $props();
</script>

<div class="ui-segmented" role="group" aria-label="Image version">
  {#each imageSides as version (version)}
    <Button variant="segment" aria-pressed={version === side} onclick={() => onselect(version)}>{imageSideLabels[version]}</Button>
  {/each}
</div>
