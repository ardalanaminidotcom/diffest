<script lang="ts">
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import chevronsLeftRight from "@iconify-icons/lucide/chevrons-left-right";
import externalLink from "@iconify-icons/lucide/external-link";
import minus from "@iconify-icons/lucide/minus";
import plus from "@iconify-icons/lucide/plus";
import { type FileDetails, formatByteSize } from "./file-details.js";
import { type ImageLayout, type ImageSide, imageSideLabels, imageSides } from "./image-viewer.js";
import Button from "./ui/button.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  details: FileDetails;
  layout: ImageLayout;
  side: ImageSide;
  reveal: number;
  expanded?: boolean;
  onopen?: ((layout: ImageLayout, side: ImageSide) => void) | undefined;
}

interface Point {
  x: number;
  y: number;
}

interface Dimensions {
  width: number;
  height: number;
}
interface Drag {
  pointer: number;
  point: Point;
}
/* eslint-enable @stylistic/key-spacing */

let { details, layout, side, reveal = $bindable(), expanded = false, onopen }: Properties = $props();
let width = $state(0);
let height = $state(0);
let dimensions = $state<Partial<Record<ImageSide, Dimensions>>>({});
let failed = $state<Partial<Record<ImageSide, boolean>>>({});
let manualScale = $state<number | null>(null);
const percent = 100;
const revealThumbRadius = 16;
const wheelStepPerLine = 0.045;
const wheelStepPerPixel = 0.0025;
const origin = {
  x: 0,
  y: 0,
};
let pan = $state<Point>(origin);
let dragging: Drag | null = null;

const sides = $derived(layout === "focus" ? [side] : imageSides);
const paneWidth = $derived(layout === "side-by-side" ? width / 2 : width);

// Both panes use the same pixel scale and offset, including when their native dimensions differ.
const imageWidth = $derived(Math.max(...sides.map(version => dimensions[version]?.width ?? 0)));
const imageHeight = $derived(Math.max(...sides.map(version => dimensions[version]?.height ?? 0)));
const fit = $derived(imageWidth && imageHeight && paneWidth && height
  ? Math.min(1, paneWidth / imageWidth, height / imageHeight)
  : 1);
const scale = $derived(manualScale ?? fit);
const zoomPercent = $derived(Math.round(scale * percent));
const scaledWidth = $derived(imageWidth * scale);
const scaledHeight = $derived(imageHeight * scale);
const maximum = $derived({
  x: Math.max(0, (scaledWidth - paneWidth) / 2),
  y: Math.max(0, (scaledHeight - height) / 2),
});
const offset = $derived({
  x: Math.min(maximum.x, Math.max(-maximum.x, pan.x)),
  y: Math.min(maximum.y, Math.max(-maximum.y, pan.y)),
});
const thumbTravel = $derived(2 * revealThumbRadius * reveal / percent);
const thumbOffset = $derived(revealThumbRadius - thumbTravel);
const divider = $derived(`calc(${ reveal }% + ${ thumbOffset }px)`);

const mask = $derived(reveal > 0 && reveal < percent ? divider : `${ reveal }%`);

function loaded(version: ImageSide, event: Event): void {
  if (!(event.currentTarget instanceof globalThis.HTMLImageElement)) return;
  const { naturalWidth, naturalHeight } = event.currentTarget;
  dimensions[version] = {
    width : naturalWidth,
    height: naturalHeight,
  };
}

function changeZoom(next: number, anchor = origin): void {
  const value = Math.min(4, Math.max(fit, next));
  const ratio = value / scale;
  const shiftX = (offset.x - anchor.x) * ratio;
  const shiftY = (offset.y - anchor.y) * ratio;
  pan = {
    x: anchor.x + shiftX,
    y: anchor.y + shiftY,
  };
  manualScale = next < fit ? null : value;
}

function wheel(event: WheelEvent): void {
  if (!expanded || !imageWidth || !event.deltaY || !(event.currentTarget instanceof globalThis.HTMLElement)) return;
  event.preventDefault();
  const bounds = event.currentTarget.getBoundingClientRect();
  const cursorX = (event.clientX - bounds.left) % paneWidth;
  const cursorY = event.clientY - bounds.top;
  const center = {
    x: paneWidth / 2,
    y: height / 2,
  };
  const anchor = {
    x: cursorX - center.x,
    y: cursorY - center.y,
  };
  changeZoom(scale * Math.exp(-event.deltaY * (event.deltaMode ? wheelStepPerLine : wheelStepPerPixel)), anchor);
}

function startPan(event: PointerEvent): void {
  if (!expanded || dragging || event.button !== 0 || event.target instanceof globalThis.HTMLInputElement
    || !(event.currentTarget instanceof globalThis.HTMLElement)) return;
  dragging = {
    pointer: event.pointerId,
    point  : {
      x: event.clientX,
      y: event.clientY,
    },
  };
  event.currentTarget.focus({ preventScroll: true });
  event.currentTarget.setPointerCapture(event.pointerId);
}

function movePan(event: PointerEvent): void {
  if (dragging?.pointer !== event.pointerId) return;
  pan = {
    x: offset.x + event.clientX - dragging.point.x,
    y: offset.y + event.clientY - dragging.point.y,
  };
  dragging.point = {
    x: event.clientX,
    y: event.clientY,
  };
}

function keyPan(event: KeyboardEvent): void {
  if (!expanded || event.currentTarget !== event.target || event.ctrlKey || event.altKey || event.metaKey) return;
  const directions: Record<string, Point> = {
    ArrowLeft: {
      x: 64,
      y: 0,
    },
    ArrowRight: {
      x: -64,
      y: 0,
    },
    ArrowUp: {
      x: 0,
      y: 64,
    },
    ArrowDown: {
      x: 0,
      y: -64,
    },
  };
  const direction = directions[event.key];
  if (!direction) return;
  event.preventDefault();
  pan = {
    x: offset.x + direction.x,
    y: offset.y + direction.y,
  };
}
</script>

{#snippet versionLabel(version: ImageSide)}
  {@const byteSize = details[version]?.byteSize}
  {@const resolution = dimensions[version]}
  <span class="inline-flex items-center gap-1.5">
    <span class={["size-1.5 rounded-full", version === "before" ? "bg-removed-ink" : "bg-added-ink"]} aria-hidden="true"></span>
    {imageSideLabels[version]}
    {#if byteSize != null}
      <span class="whitespace-nowrap font-mono text-[0.85rem] text-muted" title={formatByteSize(byteSize, true)}>
        {formatByteSize(byteSize)}
      </span>
    {/if}
    {#if resolution && expanded}
      <span class="whitespace-nowrap font-mono text-[0.85rem] text-muted compact:hidden">
        {resolution.width} × {resolution.height} px
      </span>
    {/if}
  </span>
{/snippet}

{#snippet image(version: ImageSide)}
  {@const file = details[version]}
  {@const size = dimensions[version]}
  {#if file?.preview && !failed[version]}
    <img class="pointer-events-none absolute top-1/2 left-1/2 max-w-none"
      style:width={size ? size.width * scale + "px" : "100%"}
      style:height={size ? size.height * scale + "px" : "100%"}
      style:object-fit="contain"
      style:transform={"translate(calc(-50% + " + offset.x + "px), calc(-50% + " + offset.y + "px))"}
      src={file.preview} alt={imageSideLabels[version] + " preview of " + file.path}
      onload={event => loaded(version, event)} onerror={() => { failed[version] = true; }} />
  {:else}
    <p class="absolute inset-0 m-0 grid place-items-center px-3 text-center text-muted">
      {file ? "Preview unavailable" : "File absent"}
    </p>
  {/if}
{/snippet}

<div class={["flex min-h-0 flex-col overflow-hidden", expanded ? "flex-1" : "rounded-[5px] border border-divider"]}>
  {#if expanded}
    <div class="flex shrink-0 flex-wrap items-center justify-end gap-1 border-be border-divider bg-toolbar px-3 py-1.5" role="group" aria-label="Image zoom">
      <Button aria-pressed={manualScale === null} onclick={() => { manualScale = null; pan = origin; }}>Fit</Button>
      <Button title="Actual size" aria-label="Actual size, 100 percent" aria-pressed={scale === 1}
        disabled={!imageWidth} onclick={() => changeZoom(1)}>100%</Button>
      <Button variant="icon" aria-label="Zoom out" title="Zoom out" disabled={scale <= fit} onclick={() => changeZoom(scale / 1.4)}>
        <Icon icon={minus} class="ui-icon" aria-hidden="true" />
      </Button>
      <output class="w-10 text-center font-mono text-[0.85rem] tabular-nums" aria-label="Zoom level">{zoomPercent}%</output>
      <Button variant="icon" aria-label="Zoom in" title="Zoom in" disabled={!imageWidth || scale >= 4} onclick={() => changeZoom(scale * 1.4)}>
        <Icon icon={plus} class="ui-icon" aria-hidden="true" />
      </Button>
    </div>
  {/if}
  {#if layout === "side-by-side"}
    <div class="grid shrink-0 grid-cols-2 divide-x divide-divider border-be border-divider bg-toolbar" aria-hidden="true">
      {#each imageSides as version (version)}
        <div class="px-3 py-1.5">{@render versionLabel(version)}</div>
      {/each}
    </div>
  {/if}

  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (The image surface accepts keyboard panning.) -->
  <div class={[
    "relative min-w-0 overflow-hidden bg-canvas outline-offset-[-3px]",
    expanded ? "min-h-0 flex-1 touch-none cursor-grab active:cursor-grabbing" : "h-[clamp(11rem,42vw,24rem)]",
    layout === "side-by-side" && "grid grid-cols-2 divide-x divide-divider",
  ]} tabindex={expanded ? 0 : undefined} role="group" aria-label={expanded ? "Image canvas. Use arrow keys to pan." : "Image comparison"}
    bind:clientWidth={width} bind:clientHeight={height} onwheel={wheel} onkeydown={keyPan}
    onpointerdown={startPan} onpointermove={movePan} onlostpointercapture={() => { dragging = null; }}>
    {#if layout === "swipe"}
      <div class="pointer-events-none absolute inset-0">{@render image("after")}</div>
      <div class="pointer-events-none absolute inset-0 bg-canvas" style:clip-path={`inset(0 calc(100% - ${ mask }) 0 0)`}>
        {@render image("before")}
      </div>
      <div class="pointer-events-none absolute inset-x-2 top-2 z-1 flex justify-between gap-2">
        {#each imageSides as version (version)}
          {#if onopen}
            <Button class="pointer-events-auto min-h-7!" aria-label={"Open " + imageSideLabels[version] + " image in a separate window"} onclick={() => onopen?.("focus", version)}>
              {@render versionLabel(version)}
            </Button>
          {:else}
            <span class="rounded-[5px] bg-toolbar px-2 py-1" aria-hidden="true">{@render versionLabel(version)}</span>
          {/if}
        {/each}
      </div>
      {#if onopen && !expanded}
        <Button variant="text" class="absolute inset-0 cursor-zoom-in! bg-transparent! outline-offset-[-3px]" aria-label="Open swipe comparison in a separate window"
          onclick={() => onopen("swipe", side)}>
          <span class="ui-button pointer-events-none absolute right-2 bottom-2 grid size-8 place-items-center p-0!" aria-hidden="true">
            <Icon icon={externalLink} class="ui-icon" />
          </span>
        </Button>
      {/if}
      <span class="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-foreground shadow-md" style:left={divider} aria-hidden="true"></span>
      <span class="pointer-events-none absolute top-1/2 grid size-8 -translate-1/2 place-items-center rounded-full border-2 border-foreground bg-canvas shadow-md"
        style:left={divider} aria-hidden="true">
        <Icon icon={chevronsLeftRight} class="ui-icon" />
      </span>
      <input class="ui-input reveal absolute inset-x-0 inset-y-0 m-auto h-8 w-full touch-none cursor-ew-resize appearance-none border-0! bg-transparent! p-0!"
        type="range" min="0" max="100" aria-label="Percent of Before image revealed" bind:value={reveal} />
    {:else}
      {#each sides as version (version)}
        <div class="relative h-full min-h-0 min-w-0 overflow-hidden">{@render image(version)}</div>
      {/each}
    {/if}
  </div>
</div>

<style>
  .reveal::-webkit-slider-thumb {
    appearance: none;
    width: 32px;
    height: 32px;
    border: 0;
    background: transparent;
  }
  .reveal::-moz-range-thumb {
    width: 32px;
    height: 32px;
    border: 0;
    background: transparent;
  }
</style>
