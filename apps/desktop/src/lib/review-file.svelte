<script lang="ts" module>
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { ReviewPatch } from "./patch.js";
import type { ChangedFile, Comparison, WorktreePatch } from "./revisions.js";

interface ReviewEntry {
  id: string;
  index: number;
  file: ChangedFile;
  patch: WorktreePatch | undefined;
  category: string | null | undefined;
  reviewed: boolean;
  collapsed: boolean;
  document: ReviewPatch["document"];
  previewing: boolean;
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
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import check from "@iconify-icons/lucide/check";
import chevronRight from "@iconify-icons/lucide/chevron-right";
import code from "@iconify-icons/lucide/code";
import copy from "@iconify-icons/lucide/copy";
import externalLink from "@iconify-icons/lucide/external-link";
import eye from "@iconify-icons/lucide/eye";
import plus from "@iconify-icons/lucide/plus";
import { createFileTreeIconResolver } from "@pierre/trees";
import { generatedCategory } from "./category-settings.js";
import DocumentPreview from "./document-preview.svelte";
import {
  type FileDetails, type FileDetailsSource, type FilePreview, type GitHubFileReview, fileDetailsSource, fileName,
  fileSizeChange, openReviewImage,
} from "./file-details.js";
import FilePreviews from "./file-previews.svelte";
import FileSizeChange from "./file-size-change.svelte";
import { githubError } from "./github.js";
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
import ViewedCheckbox from "./ui/viewed-checkbox.svelte";

interface Properties {
  entry: ReviewEntry;
  position: "first" | "middle" | "last";
  headerLayout: "standard" | "compact" | "stacked";
  inlineImageTools: boolean;
  host: HTMLElement;
  slots: ReviewSlots;
  readPreview(source: FileDetailsSource, text?: boolean): FilePreview;
  checkout: string;
  comparison: Comparison | null;
  github?: GitHubFileReview | undefined;
  contextUnavailable?: boolean;
  binary: boolean;
  diffLayout: DiffLayout;
  imageLayoutOverride?: ImageLayout | undefined;
  theme: Theme;
  onimagelayout(layout: ImageLayout): void;
  sizeChange: number | null;
  modes: string;
  busy: boolean;
  onpreview(): void;
  ontoggle(): void;
  onreview(index: number): void;
  onstage(patch: WorktreePatch): void;
}

const {
  entry, position, headerLayout, inlineImageTools, host, slots, readPreview, checkout, comparison, github, binary,
  contextUnavailable, sizeChange, modes, busy, onpreview, ontoggle, onreview, onstage, diffLayout, imageLayoutOverride,
  theme, onimagelayout,
}: Properties = $props();
const { index, file, patch, category, reviewed, collapsed } = $derived(entry);
const name = $derived(fileName(file.path));
const { resolveIcon } = createFileTreeIconResolver("complete");
const fileIcon = $derived(resolveIcon("file-tree-icon-file", file.path));
let details = $state.raw<FileDetails | null>(null);
let detailsError = $state("");
let viewerError = $state("");
let copyStatus = $state<"copied" | "failed" | null>(null);
const copyMessage = $derived(copyStatus && (copyStatus === "copied" ? "Path copied" : "Could not copy path"));
const copyFeedbackDuration = 1800;

$effect(() => {
  if (!copyStatus) return;
  const timer = globalThis.setTimeout(() => {
    copyStatus = null;
  }, copyFeedbackDuration);
  return () => globalThis.clearTimeout(timer);
});

async function copyPath(): Promise<void> {
  try {
    await globalThis.navigator.clipboard.writeText(file.path);
    copyStatus = "copied";
  } catch {
    copyStatus = "failed";
  }
}

let openingViewer = $state(false);
let selectedSide = $state<ImageSide>("after");
let reveal = $state(defaultImageReveal);
const source = $derived(fileDetailsSource(file, {
  comparison,
  fingerprint: patch?.fingerprint,
  github,
}));
const imageLayout = $derived(imageLayoutOverride ?? defaultImageLayout(diffLayout));
const imageSide = $derived(availableImageSide(details, selectedSide));
const imagePair = $derived(details !== null && hasImagePair(details));
const canExpand = $derived(!!details?.[imageSide]?.preview);
const hasBadge = $derived(category === generatedCategory || file.status === "U");
const compactActions = $derived(headerLayout !== "standard" && (Boolean(entry.document) || hasBadge));
const delta = $derived(binary ? (details && fileSizeChange(details)) ?? sizeChange : null);

$effect(() => {
  host.id = `file-review-${ index }`;
  host.setAttribute("role", "group");
  host.setAttribute("aria-label", file.path);
  host.dataset.reviewPosition = position;
  host.dataset.headerLayout = headerLayout;
});

$effect(() => {
  details = null;
  detailsError = "";
  if (collapsed) return;
  if (!entry.previewing && !binary && (file.patch || file.pages)) return;
  if (!source) return;

  viewerError = "";
  const preview = readPreview(source, Boolean(entry.document));
  if (!(preview instanceof Promise)) {
    details = preview;
    return;
  }

  let current = true;
  void preview.then(
    (result) => {
      if (!current) return;
      details = result;
      if (result) return;

      detailsError = source.kind === "github" ? "Diff unavailable from GitHub" : "File preview unavailable";
    },
    (error: unknown) => {
      if (current) detailsError = githubError(error);
    },
  );
  return () => {
    current = false;
  };
});

// A newly measured preview can extend past the old end of the virtual scroll area.
$effect(() => {
  if (!entry.previewing || collapsed || !details) return;
  const frame = globalThis.requestAnimationFrame(() => {
    if (slots.metadata.contains(host.ownerDocument.activeElement)) host.scrollIntoView({ block: "nearest" });
  });
  return () => globalThis.cancelAnimationFrame(frame);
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
    await openReviewImage(checkout, source, options);
  } catch (error) {
    viewerError = githubError(error);
  } finally {
    openingViewer = false;
  }
}

function portal(node: HTMLElement, target: HTMLElement): { destroy(): void; } {
  target.append(node);
  return { destroy: () => node.remove() };
}
</script>

{#snippet imageTools()}
  {#if imagePair}
    <Picker id={"image-layout-" + index} label="Image layout" value={imageLayout} groups={imageLayoutChoices} portalMenu
      onselect={value => onimagelayout(value as ImageLayout)} />
  {/if}
  {#if canExpand}
    <Button variant="primary" class="inline-flex items-center gap-1.5" title="Open in a separate window"
      aria-label="Expand image viewer" disabled={openingViewer}
      onclick={() => { void openImage(imagePair ? imageLayout : "focus", imageSide); }}>
      <Icon icon={externalLink} class="ui-icon" aria-hidden="true" />
      Expand
    </Button>
  {/if}
{/snippet}

<!-- Keep the Svelte event root in the CodeView item, which owns the three light-DOM slots. -->
<div hidden>
  <div class={["flex items-center", headerLayout === "compact" ? "gap-[2px]" : "gap-1"]} use:portal={slots.prefix}>
    <h2 class="m-0">
      <Button variant="quiet" class="group aria-expanded:border-transparent aria-expanded:bg-transparent hover:bg-hover"
        data-review-disclosure aria-expanded={!collapsed} onclick={ontoggle}>
        <Icon icon={chevronRight} class="ui-icon text-muted motion-safe:transition-transform group-aria-expanded:rotate-90" aria-hidden="true" />
        <span class="sr-only">Toggle diff for {name}</span>
      </Button>
    </h2>
    <ViewedCheckbox label={`Reviewed: ${ name }`} checked={reviewed} disabled={busy}
      title={reviewed ? "Clear review mark" : "Mark as reviewed"} onchange={() => onreview(index)} />
    <svg class={["size-[17px] shrink-0", headerLayout === "compact" ? "ms-[3px]" : "ms-2"]}
      data-icon-token={fileIcon.token} viewBox="0 0 16 16" aria-hidden="true">
      <use href={`#${ fileIcon.name }`}></use>
    </svg>
  </div>

  <div class={["flex min-w-0 items-center justify-end text-foreground",
    headerLayout === "compact" ? "gap-[4px] [&>button:not(.copy-path)]:px-[5px]" : "gap-2"]} use:portal={slots.metadata}>
    {#if file.pages}
      {#if file.pages.added}<code class="text-added-ink">+{file.pages.added.toLocaleString("en")}</code>{/if}
      {#if file.pages.removed}<code class="text-removed-ink">−{file.pages.removed.toLocaleString("en")}</code>{/if}
    {/if}
    {#if delta !== null}<FileSizeChange {delta} />{/if}
    {#if entry.document && source}
      {@const action = entry.previewing ? "Source" : "Preview"}
      <Button variant={compactActions ? "icon" : "default"} class="text-[12px]" title={action} data-preview-toggle onclick={onpreview}>
        {#if compactActions}<Icon icon={entry.previewing ? code : eye} class="ui-icon" aria-hidden="true" />{/if}
        <span class:sr-only={compactActions}>{action}</span>
      </Button>
    {/if}
    {#if inlineImageTools}{@render imageTools()}{/if}
    {#if detailsError}<p class="m-0 text-removed-ink" role="alert">{detailsError}</p>{/if}
    {#if contextUnavailable}<span class="min-w-0 truncate text-muted" title="Full file context unavailable" role="status">Full file context unavailable</span>{/if}
    {#snippet badge(text: string)}
      <span title={text} class={["truncate rounded-[5px] border border-divider text-[0.75rem]",
        compactActions ? "px-[3px]" : "px-[0.38rem] py-[0.15rem]"]}>{text}</span>
    {/snippet}
    <span class={compactActions && hasBadge ? "grid min-w-0 justify-items-center leading-[14px]" : "contents"}>
      <span class={compactActions && hasBadge ? "flex max-w-full gap-1" : "contents"}>
        {#if category === generatedCategory}{@render badge(generatedCategory)}{/if}
        {#if file.status === "U"}{@render badge("Conflicted")}{/if}
      </span>
      {#if patch}
        {@const status = patch.side === "staged" ? "Staged" : "Unstaged"}
        <span title={status} class={["max-w-full truncate text-[11.5px] font-medium", patch.side === "staged" ? "text-added-ink" : "text-muted"]}>
          {status}
        </span>
      {/if}
    </span>
    {#if patch?.side === "unstaged"}
      {@const unstaged = patch}
      <Button variant={compactActions ? "icon" : "default"} class="shrink-0 text-[0.85rem] whitespace-nowrap" title="Stage file"
        onclick={() => onstage(unstaged)} disabled={busy || !unstaged.reviewed || unstaged.status === "U"}>
        {#if compactActions}<Icon icon={plus} class="ui-icon" aria-hidden="true" />{/if}
        <span class:sr-only={compactActions}>Stage file</span>
      </Button>
    {/if}
    <Button variant="quiet" class="copy-path text-muted" title={copyMessage || "Copy file path"}
      aria-label="Copy file path" onclick={copyPath}>
      <Icon icon={copyStatus === "copied" ? check : copy} class="size-[14px]" aria-hidden="true" />
    </Button>
    <span role="status" class={copyStatus === "failed" ? "text-removed-ink" : "sr-only"}>{copyMessage}</span>
  </div>

  <div class="text-foreground" use:portal={slots.body}>
    {#if !collapsed}
      {#if modes}<pre class="m-0 p-2 font-diff text-muted" aria-label="File mode change">{modes}</pre>{/if}
      {#if entry.document && entry.previewing}
        {#if details}
          <DocumentPreview format={entry.document} {name} text={file.status === "D" ? details.before?.text : details.after?.text} />
        {:else if !detailsError}
          <p class="p-3 text-muted" role="status">Loading preview…</p>
        {/if}
      {:else if binary && details}
        {#if !inlineImageTools && canExpand}
          <div class="flex items-center justify-end gap-2 px-3 pt-3">
            {@render imageTools()}
          </div>
        {/if}
        <FilePreviews {details} layout={imageLayout} side={imageSide} bind:reveal onside={side => { selectedSide = side; }}
          onopen={(next, side) => { void openImage(next, side); }} />
        {#if viewerError}<p class="m-0 px-3 pb-3 text-removed-ink" role="alert">{viewerError}</p>{/if}
      {:else if !file.pages && (binary || !file.patch) && !detailsError}
        <p class="m-0 px-[0.8rem] py-[0.55rem] text-muted" role="status">{details ? "No text diff available." : "Loading file…"}</p>
      {/if}
    {/if}
  </div>
</div>

<style>
  /* Pierre scopes the Complete palette to its tree. Match its tokens in the diff header. */
  [data-icon-token="default"],
  [data-icon-token="text"] { color: var(--ui-file-neutral); }
  [data-icon-token="npm"],
  [data-icon-token="postcss"],
  [data-icon-token="ruby"],
  [data-icon-token="svelte"],
  [data-icon-token="yml"] { color: var(--ui-file-red); }
  [data-icon-token="git"] { color: var(--ui-file-git); }
  [data-icon-token="claude"],
  [data-icon-token="html"],
  [data-icon-token="json"],
  [data-icon-token="rust"],
  [data-icon-token="svg"],
  [data-icon-token="swift"],
  [data-icon-token="zig"],
  [data-icon-token="zip"] { color: var(--ui-file-orange); }
  [data-icon-token="babel"],
  [data-icon-token="browserslist"],
  [data-icon-token="javascript"] { color: var(--ui-file-yellow); }
  [data-icon-token="bash"],
  [data-icon-token="markdown"],
  [data-icon-token="svgo"],
  [data-icon-token="vue"] { color: var(--ui-file-green); }
  [data-icon-token="mcp"],
  [data-icon-token="prettier"],
  [data-icon-token="table"] { color: var(--ui-file-teal); }
  [data-icon-token="go"],
  [data-icon-token="oxc"],
  [data-icon-token="react"],
  [data-icon-token="tailwind"] { color: var(--ui-file-cyan); }
  [data-icon-token="biome"],
  [data-icon-token="c"],
  [data-icon-token="cpp"],
  [data-icon-token="docker"],
  [data-icon-token="python"],
  [data-icon-token="typescript"],
  [data-icon-token="vscode"],
  [data-icon-token="webpack"] { color: var(--ui-file-blue); }
  [data-icon-token="bootstrap"],
  [data-icon-token="css"],
  [data-icon-token="eslint"],
  [data-icon-token="terraform"],
  [data-icon-token="wasm"] { color: var(--ui-file-violet); }
  [data-icon-token="astro"],
  [data-icon-token="database"],
  [data-icon-token="vite"] { color: var(--ui-file-purple); }
  [data-icon-token="graphql"],
  [data-icon-token="image"],
  [data-icon-token="sass"] { color: var(--ui-file-pink); }
  [data-icon-token="bun"] { color: var(--ui-file-bun); }
</style>
