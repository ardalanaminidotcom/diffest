<script lang="ts" module>
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { ChangedFile, Comparison, WorktreePatch } from "./revisions.js";

interface ReviewEntry {
  id: string;
  index: number;
  file: ChangedFile;
  patch: WorktreePatch | undefined;
  category: string | null | undefined;
  reviewed: boolean;
  collapsed: boolean;
}

interface ReviewSlots {
  prefix: HTMLElement;
  metadata: HTMLElement;
  body: HTMLElement;
}

export type { ReviewEntry, ReviewSlots };
</script>

<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { DiffLayout } from "./revisions.js";
import type { Theme } from "./theme.js";
import type { Snippet } from "svelte";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import check from "@iconify-icons/lucide/check";
import chevronRight from "@iconify-icons/lucide/chevron-right";
import externalLink from "@iconify-icons/lucide/external-link";
import { invoke } from "@tauri-apps/api/core";
import { generatedCategory } from "./category-settings.js";
import { type FileDetails, fileDetailsSource, fileName, fileSizeChange } from "./file-details.js";
import FilePreviews from "./file-previews.svelte";
import FileSizeChange from "./file-size-change.svelte";
import {
  type ImageLayout,
  type ImageSide,
  type ImageViewerOptions,
  availableImageSide,
  defaultImageLayout,
  defaultImageReveal,
  hasImagePair,
  imageLayoutChoices,
} from "./image-viewer.js";
import Button from "./ui/button.svelte";
import Picker from "./ui/picker.svelte";

interface Properties {
  entry: ReviewEntry;
  position: "first" | "middle" | "last";
  host: HTMLElement;
  slots: ReviewSlots;
  checkout: string;
  comparison: Comparison | null;
  binary: boolean;
  diffLayout: DiffLayout;
  imageLayoutOverride?: ImageLayout | undefined;
  theme: Theme;
  onimagelayout(layout: ImageLayout): void;
  sizeChange: number | null;
  modes: string;
  busy: boolean;
  unavailable?: Snippet | undefined;
  ontoggle(): void;
  onreview(index: number): void;
  onstage(patch: WorktreePatch): void;
}

const {
  entry, position, host, slots, checkout, comparison, binary, sizeChange, modes, busy, unavailable,
  ontoggle, onreview, onstage, diffLayout, imageLayoutOverride, theme, onimagelayout,
}: Properties = $props();
const { index, file, patch, category, reviewed, collapsed } = $derived(entry);
const name = $derived(fileName(file.path));
let details = $state.raw<FileDetails | null>(null);
let detailsError = $state("");
let viewerError = $state("");
let openingViewer = $state(false);
let selectedSide = $state<ImageSide>("after");
let reveal = $state(defaultImageReveal);
const source = $derived(fileDetailsSource(file, comparison, patch?.fingerprint ?? null));
const imageLayout = $derived(imageLayoutOverride ?? defaultImageLayout(diffLayout));
const imageSide = $derived(availableImageSide(details, selectedSide));
const imagePair = $derived(details !== null && hasImagePair(details));
const canExpand = $derived(!!details?.[imageSide]?.preview);
const delta = $derived(binary ? (details && fileSizeChange(details)) ?? sizeChange : null);

$effect(() => {
  host.id = `file-review-${ index }`;
  host.setAttribute("role", "group");
  host.setAttribute("aria-label", file.path);
  host.dataset.reviewPosition = position;
});

$effect(() => {
  if (collapsed) return;
  if (!binary && file.patch) return;
  if (!source) return;

  let current = true;
  detailsError = "";
  viewerError = "";
  void invoke<FileDetails>("read_file_details", {
    checkout,
    source,
  }).then(
    (result) => {
      if (!current) return;
      details = result;
    },
    (error: unknown) => {
      if (current) detailsError = String(error);
    },
  );
  return () => {
    current = false;
    details = null;
    detailsError = "";
  };
});

async function openImage(layout: ImageLayout, side: ImageSide): Promise<void> {
  if (!source || !details?.[side]?.preview || openingViewer) return;
  const options: ImageViewerOptions = {
    layout,
    side,
    reveal,
    theme,
  };
  openingViewer = true;
  viewerError = "";
  try {
    await invoke("open_image_viewer", {
      checkout,
      source,
      options,
    });
  } catch (error) {
    viewerError = String(error);
  } finally {
    openingViewer = false;
  }
}

function portal(node: HTMLElement, target: HTMLElement): { destroy(): void; } {
  target.append(node);
  return { destroy: () => node.remove() };
}
</script>

<!-- Keep the Svelte event root in the CodeView item, which owns the three light-DOM slots. -->
<div hidden>
  <div class="flex items-center gap-1" use:portal={slots.prefix}>
    <h2 class="m-0">
      <Button variant="quiet" class="group aria-expanded:border-transparent aria-expanded:bg-transparent hover:bg-hover"
        data-review-disclosure aria-expanded={!collapsed} onclick={ontoggle}>
        <Icon icon={chevronRight} class="ui-icon text-muted group-aria-expanded:rotate-90" aria-hidden="true" />
        <span class="sr-only">Toggle diff for {name}</span>
      </Button>
    </h2>
    <span class="ui-checkbox-control">
      <input class="ui-checkbox"
        type="checkbox" checked={reviewed} aria-disabled={busy} aria-label={"Reviewed: " + name}
        title={reviewed ? "Clear review mark" : "Mark as reviewed"} onclick={(event) => {
          event.preventDefault();
          if (!busy) onreview(index);
        }} />
      <Icon icon={check} class="ui-checkbox-check" aria-hidden="true" />
    </span>
  </div>

  <div class="flex flex-wrap items-center gap-1 text-foreground" use:portal={slots.metadata}>
    {#if delta !== null}<FileSizeChange {delta} />{/if}
    {#snippet badge(text: string)}
      <span class="rounded-[5px] border border-divider px-[0.38rem] py-[0.15rem] text-[0.75rem]">{text}</span>
    {/snippet}
    {#if imagePair}
      <Picker id={"image-layout-" + index} label="Image layout" value={imageLayout} groups={imageLayoutChoices} portalMenu
        onselect={value => onimagelayout(value as ImageLayout)} />
    {/if}
    {#if canExpand}
      <Button variant="primary" class="inline-flex items-center gap-1.5" title="Open in a separate window" aria-label="Expand image viewer" disabled={openingViewer}
        onclick={() => { void openImage(imagePair ? imageLayout : "focus", imageSide); }}>
        <Icon icon={externalLink} class="ui-icon" aria-hidden="true" />
        Expand
      </Button>
    {/if}
    {#if detailsError}<p class="m-0 text-removed-ink" role="alert">{detailsError}</p>{/if}
    {#if category === generatedCategory}{@render badge(generatedCategory)}{/if}
    {#if patch}{@render badge(patch.side === "staged" ? "Staged" : "Unstaged")}{/if}
    {#if file.status === "U"}{@render badge("Conflicted")}{/if}
    {#if patch?.side === "unstaged"}
      {@const unstaged = patch}
      <Button class="text-[0.85rem] whitespace-nowrap" onclick={() => onstage(unstaged)}
        disabled={busy || !unstaged.reviewed || unstaged.status === "U"}>Stage file</Button>
    {/if}
  </div>

  <div class="text-foreground" use:portal={slots.body}>
    {#if !collapsed}
      {#if modes}<pre class="m-0 p-2 font-diff text-muted" aria-label="File mode change">{modes}</pre>{/if}
      {#if binary && details}
        <FilePreviews {details} layout={imageLayout} side={imageSide} bind:reveal onside={side => { selectedSide = side; }}
          onopen={(next, side) => { void openImage(next, side); }} />
        {#if viewerError}<p class="m-0 px-3 pb-3 text-removed-ink" role="alert">{viewerError}</p>{/if}
      {:else if (binary || !file.patch) && !detailsError}
        {#if unavailable && !source}
          {@render unavailable()}
        {:else}
          <p class="m-0 px-[0.8rem] py-[0.55rem] text-muted" role="status">{details ? "No text diff available." : "Loading file…"}</p>
        {/if}
      {/if}
    {/if}
  </div>
</div>
