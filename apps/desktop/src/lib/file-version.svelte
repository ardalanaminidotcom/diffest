<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */

import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import externalLink from "@iconify-icons/lucide/external-link";
import { type FileVersion, formatByteSize } from "./file-details.js";
import Button from "./ui/button.svelte";

interface Properties {
  label: string;
  version: FileVersion | null;
  onopen?: (() => void) | undefined;
}

interface Dimensions {
  width: number;
  height: number;
}

const { label, version, onopen }: Properties = $props();
let dimensions = $state<Dimensions>();
let image = $state<HTMLImageElement>();
let previewFailed = $state(false);

function aspectRatio(width: number, height: number): string {
  let divisor = width;
  let remainder = height;
  while (remainder) [divisor, remainder] = [remainder, divisor % remainder];

  return `${ width / divisor }:${ height / divisor }`;
}

function imageLoaded(): void {
  if (!image) return;

  dimensions = {
    width : image.naturalWidth,
    height: image.naturalHeight,
  };
}
</script>

{#snippet preview(src: string, path: string)}
  <img class="mx-auto block max-h-96 max-w-full" bind:this={image} {src} alt={`${ label } preview of ${ path }`}
    onload={imageLoaded} onerror={() => previewFailed = true} />
{/snippet}

<div class="min-w-0 rounded-[0.35rem] border border-divider p-[0.65rem] text-[0.85rem]">
  <div class="mb-1 flex flex-wrap items-baseline justify-between gap-x-2">
    <h3 class="m-0 text-[length:inherit]">{label}</h3>
    {#if version?.byteSize != null}
      <span class="font-mono whitespace-nowrap text-muted tabular-nums"
        title={formatByteSize(version.byteSize, true)}>{formatByteSize(version.byteSize)}</span>
    {/if}
  </div>
  {#if version?.preview && !previewFailed}
    {#if onopen}
      <Button variant="text" class="relative mt-2 block w-full cursor-zoom-in! p-0!" aria-label={"Open " + label + " image in a separate window"}
        onclick={onopen}>
        {@render preview(version.preview, version.path)}
        <span class="ui-button pointer-events-none absolute right-1 bottom-1 grid size-8 place-items-center p-0!" aria-hidden="true">
          <Icon icon={externalLink} class="ui-icon" />
        </span>
      </Button>
    {:else}
      <div class="mt-2">{@render preview(version.preview, version.path)}</div>
    {/if}
    {#if dimensions}
      <p class="m-0 mt-[0.4rem] text-muted">{dimensions.width} × {dimensions.height} px · {aspectRatio(dimensions.width, dimensions.height)}</p>
    {/if}
  {:else}
    <p class="m-0 mt-[0.4rem] text-muted">{version ? "Preview unavailable" : "File absent"}</p>
  {/if}
</div>
