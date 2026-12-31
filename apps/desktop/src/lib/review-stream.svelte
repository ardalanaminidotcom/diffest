<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { ImageLayout } from "./image-viewer.js";
import type { ChangedFile, Comparison, DiffLayout, LongLine, WorktreePatch } from "./revisions.js";
import type { Theme } from "./theme.js";
import { type CodeViewItem, type CodeViewOptions, CodeView } from "@pierre/diffs";
import { mount, onMount, tick, unmount } from "svelte";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import { type FileCategory, generatedCategory } from "./category-settings.js";
import {
  type FileDetailsSource, type FilePreview, type GitHubFileReview, fileDetailsSource, readReviewFile,
} from "./file-details.js";
import LongLineView from "./long-line.svelte";
import { createPageReader, pagePlaceholder, plainPage } from "./patch-pages.js";
import { type ReviewPatch, hydrateReviewDiff, previewItem } from "./patch.js";
import ReviewFile, { type ReviewEntry, type ReviewSlots } from "./review-file.svelte";
import streamStyles from "./review-stream.css?raw";
import { getReviewWorkerPool } from "./review-worker-pool.js";
import { usesWebKit } from "./window-chrome.js";

interface Properties {
  files: ChangedFile[];
  order: number[];
  categories: FileCategory[] | null;
  reviewedFiles: Set<number>;
  worktree: WorktreePatch[] | null;
  comparison: Comparison | null;
  checkout: string;
  github?: GitHubFileReview;
  layout: DiffLayout;
  theme: Theme;
  patches: ReviewPatch[];
  sizeChange(index: number): number | null;
  busy: boolean;
  onactivefile(index: number): void;
  onscroll(): void;
  onreview(index: number): void;
  onstage(patch: WorktreePatch): void;
}

interface VersionedItem {
  item: CodeViewItem<undefined>;
  data: ReviewPatch;
  contextKey: string;
  requestedPage: boolean;
  requestedContext: boolean;
  page: number;
  owner: string;
  line?: LongLine | undefined;
  empty: boolean;
  previewing: boolean;
}

interface MountedFile {
  slots: ReviewSlots;
  controls?: Record<string, unknown>;
  line?: Record<string, unknown>;
}

interface FilePosition {
  offset: number;
  collapsed: boolean | null;
}

const {
  files, order, categories, reviewedFiles, worktree, comparison, checkout, github, layout, theme, patches,
  sizeChange, busy, onactivefile, onscroll, onreview, onstage,
}: Properties = $props();
const overrides = new SvelteMap<string, boolean>();
const documentPreviews = new SvelteSet<string>();
const imageLayouts = new SvelteMap<string, ImageLayout>();
const missingContext = new SvelteMap<string, string>();
const itemsById = new Map<string, VersionedItem>();
const mounted = new Map<string, MountedFile>();
const readPatchPage = createPageReader();
const previews = new Map<string, FilePreview>();
let previewContext = "";
let root: HTMLElement;
const webkit = usesWebKit();

// CodeView uses the header height to position sticky headers and virtualized files.
const standardHeaderWidth = 460;
const compactHeaderWidth = 350;
const imageToolsWidth = 600;
const singleRowHeight = 44;
const stackedHeight = 76;
let paneWidth = $state(0);
const headerLayout = $derived.by(() => {
  if (!paneWidth || paneWidth >= standardHeaderWidth) return "standard";
  return paneWidth < compactHeaderWidth ? "stacked" : "compact";
});
const inlineImageTools = $derived(!paneWidth || paneWidth >= imageToolsWidth);
const itemMetrics = $derived({
  lineHeight      : 22,
  diffHeaderHeight: headerLayout === "stacked" ? stackedHeight : singleRowHeight,
});
let viewer: CodeView | null = null;
let pendingFocus: {
  id: string;
  preview: boolean;
} | null = null;
let retainedFocus: HTMLElement | null = null;
let jumpedFile: string | null = null;
let jumpedFileOffset = 0;
let hasScrolled = false;
let preserveViewedLayout = false;
let activeFileSyncQueued = false;
const activeFileViewportFraction = 0.2;
const streamLayout = {
  gap          : 10,
  paddingTop   : 0,
  paddingBottom: 10,
};

function fileId(index: number): string {
  return worktree?.[index]?.fingerprint ?? String(index);
}

const entries = $derived.by(() => {
  const result = new Map<string, ReviewEntry>();
  for (const index of order) {
    const file = files[index];
    const patch = worktree?.[index];
    const category = categories === null ? null : categories[index]?.category;
    const reviewed = patch?.reviewed ?? reviewedFiles.has(index);
    const id = fileId(index);
    const collapseByDefault = reviewed || category === generatedCategory;
    result.set(id, {
      id,
      index,
      file,
      patch,
      category,
      document  : patches[index].document,
      previewing: documentPreviews.has(id),
      reviewed,
      collapsed: category === null || (overrides.get(id) ?? collapseByDefault),
    });
  }
  return result;
});

function slotsFor(id: string): ReviewSlots {
  const existing = mounted.get(id);
  if (existing) return existing.slots;

  const ownerDocument = root.ownerDocument;
  const slots = {
    prefix  : ownerDocument.createElement("div"),
    metadata: ownerDocument.createElement("div"),
    body    : ownerDocument.createElement("div"),
  };
  mounted.set(id, { slots });
  return slots;
}

function headerSlot(id: string, part: "prefix" | "metadata"): HTMLElement {
  const slot = slotsFor(id)[part];
  const active = root.ownerDocument.activeElement;

  // Pierre reparents the slotted element while updating its header.
  if (active instanceof globalThis.HTMLElement && slot.contains(active)) retainedFocus = active;
  return slot;
}

function restoreFocus(): void {
  if (pendingFocus !== null) {
    const { id, preview } = pendingFocus;
    const slots = mounted.get(id)?.slots;
    const button = preview
      ? slots?.metadata.querySelector<HTMLButtonElement>("[data-preview-toggle]")
      : slots?.prefix.querySelector<HTMLButtonElement>("[data-review-disclosure]");
    if (!button?.isConnected) return;
    button.focus({ preventScroll: true });
    if (button.ownerDocument.activeElement === button) pendingFocus = null;
  } else if (retainedFocus?.isConnected) {
    retainedFocus.focus({ preventScroll: true });
  }
  retainedFocus = null;
}

const contextKey = $derived(JSON.stringify([checkout, comparison?.start, comparison?.end, github]));

function readPreview(source: FileDetailsSource, text = false): FilePreview {
  if (previewContext !== contextKey) {
    previews.clear();
    previewContext = contextKey;
  }

  // Worktree entries use the patch fingerprint as their ID.
  const key = source.kind === "worktree" ? source.fingerprint : JSON.stringify(source);
  const cached = previews.get(key);
  if (cached) return cached;

  const request = readReviewFile(checkout, source, text);
  previews.set(key, request);
  void request.then(
    (details) => {
      if (previews.get(key) !== request) return;
      if (details) previews.set(key, details);
      else previews.delete(key);
    },
    () => {
      if (previews.get(key) === request) previews.delete(key);
    },
  );
  return request;
}

function itemFor(entry: ReviewEntry, page = 0, line?: LongLine): CodeViewItem<undefined> {
  const { index, collapsed, file, previewing } = entry;
  const id = page ? `${ entry.id }/${ page }` : entry.id;
  const data = patches[index];
  const previous = itemsById.get(id);
  const sameFile = previous?.data === data && previous.contextKey === contextKey && previous.previewing === previewing;
  if (sameFile && previous.item.collapsed === collapsed) return previous.item;

  const empty = !!line || file.pages?.rows[page] === 0;
  let content = data.item;
  if (sameFile) {
    content = previous.item;
  } else if (previewing || empty) {
    content = previewItem(file);
  } else if (page && file.pages) {
    content = {
      type    : "diff",
      fileDiff: pagePlaceholder(file.pages.rows[page], file),
    };
  }
  const identity = {
    id,
    collapsed,
    version: (previous?.item.version ?? 0) + 1,
  };
  const item: CodeViewItem<undefined> = content.type === "diff"
    ? {
        ...content,
        ...identity,
        annotations: page
          ? []
          : [
              {
                lineNumber: 0,
                side      : "additions",
              },
            ],
      }
    : {
        ...content,
        ...identity,
        annotations: [{ lineNumber: 0 }],
      };
  itemsById.set(id, {
    item,
    data,
    contextKey,
    requestedPage: false,
    requestedContext: sameFile && !file.pages && previous.requestedContext,
    page,
    owner: entry.id,
    line,
    empty,
    previewing,
  });
  return item;
}

async function loadDiffContext(item: CodeViewItem<undefined>): Promise<void> {
  if (item.type !== "diff" || item.collapsed || !item.fileDiff.isPartial) return;
  const { fileDiff, id } = item;
  if (fileDiff.type !== "change" && fileDiff.type !== "rename-changed") return;
  const entry = entries.get(id);
  const current = itemsById.get(id);
  if (!entry || entry.file.status === "U" || !current || current.item !== item || current.requestedContext
    || current.data.omittedChanges) return;
  const source = fileDetailsSource(entry.file, {
    comparison,
    fingerprint: entry.patch?.fingerprint,
    github,
  });
  if (!source) return;

  // A complete addition or deletion already contains the entire file.
  if (source.kind === "github" && (source.status === "A" || source.status === "D")) return;
  current.requestedContext = true;
  let hydrated = null;
  let failed = false;
  try {
    const details = await (entry.document ? readPreview(source, true) : readReviewFile(checkout, source, true));
    if (current.contextKey !== contextKey) return;
    hydrated = details && hydrateReviewDiff(fileDiff, details);
  } catch {
    failed = true;
  }
  const latest = itemsById.get(id);
  const active = entries.get(id);
  if (!viewer || !latest || !active || latest.contextKey !== contextKey
    || current.contextKey !== contextKey || patches[active.index] !== current.data
    || latest.item.type !== "diff" || latest.item.fileDiff !== fileDiff) return;
  if (!hydrated) {
    // Retry a failed read on the next render, but don't keep fetching a mismatched file.
    if (failed) latest.requestedContext = false;
    if (source.kind === "github") missingContext.set(id, current.contextKey);
    return;
  }
  missingContext.delete(id);
  const next = {
    ...latest.item,
    fileDiff: hydrated,
    version : (latest.item.version ?? 0) + 1,
  };
  latest.item = next;
  viewer.updateItem(next);
}

// CodeView mounts the viewport and an overscan region. Keep only those
// pages parsed, and discard late reads when the user jumps or switches reviews.
async function loadPage(current: VersionedItem, file: ChangedFile): Promise<void> {
  const { item } = current;
  if (item.type !== "diff" || item.collapsed || current.requestedPage) return;
  current.requestedPage = true;
  const visible = (): boolean => itemsById.get(item.id) === current && current.requestedPage;
  const fileDiff = await readPatchPage(file, current.page, visible)
    .catch((error: unknown) => plainPage(`Cannot read this part of the diff. ${ String(error) }`, file));
  if (!viewer || !fileDiff || !visible()) return;
  current.item = {
    ...item,
    fileDiff,
    version: (item.version ?? 0) + 1,
  };
  viewer.updateItem(current.item);
  if (file.pages?.rows.length === 1) void loadDiffContext(current.item);
}

function releasePage(current: VersionedItem, file: ChangedFile): void {
  const { item, page } = current;
  if (item.type !== "diff" || !file.pages || !current.requestedPage) return;
  const fileDiff = pagePlaceholder(file.pages.rows[page], file);
  const placeholder = {
    ...current,
    requestedPage: false,
    requestedContext: false,
    item            : {
      ...item,
      fileDiff,
      version: (item.version ?? 0) + 1,
    },
  };
  itemsById.set(item.id, placeholder);
  globalThis.queueMicrotask(() => {
    if (itemsById.get(item.id) === placeholder && !placeholder.requestedPage) viewer?.updateItem(placeholder.item);
  });
}

function scrollToFile(id: string, offset: number): void {
  jumpedFile = id;
  jumpedFileOffset = offset;
  viewer?.scrollTo({
    type  : "item",
    id,
    align : "start",
    offset: -offset,
  });
}

// Use logical scroll coordinates so a physical scroll page isn't mistaken for the end of the review.
function maximumScrollTop(view: CodeView): number {
  const contentHeight = view.getItemTopOffset() + view.getScrollHeight() + streamLayout.paddingBottom;
  return Math.max(0, contentHeight - view.getHeight());
}

// WebKit can paint a wheel step before CodeView repositions its virtualized rows,
// moving the nested sticky header for one frame. Commit both in the same frame.
function syncWheelScroll(view: CodeView): () => void {
  let delta = 0;
  let frame: number | null = null;

  function applyScroll(): void {
    frame = null;
    const top = view.getScrollTop();
    const target = top + delta;

    // Let CodeView clamp overshoots without carrying a fraction into the reverse gesture.
    const pixels = target > 0 && target < maximumScrollTop(view) ? Math.trunc(delta) : delta;
    delta -= pixels;
    const first = order[0];
    if (!pixels || first == null) return;

    // The first file starts at zero. Position targets subtract the sticky header
    // height, which would swallow small steps away from the bottom.
    view.scrollTo({
      type  : "item",
      id    : fileId(first),
      align : "start",
      offset: -(top + pixels),
    });
    view.render(true);
  }

  function wheel(event: WheelEvent): void {
    if (event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
      || event.deltaMode !== globalThis.WheelEvent.DOM_DELTA_PIXEL
      || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    event.preventDefault();
    delta += event.deltaY;
    frame ??= globalThis.requestAnimationFrame(applyScroll);
  }

  root.addEventListener("wheel", wheel, { passive: false });
  return () => {
    root.removeEventListener("wheel", wheel);
    if (frame !== null) globalThis.cancelAnimationFrame(frame);
  };
}

function mountControls(host: HTMLElement, initial: ReviewEntry): void {
  const { id } = initial;
  const slots = slotsFor(id);
  host.classList.add("review-file", "block");
  mounted.set(id, {
    slots,
    controls: mount(ReviewFile, {
      target: host,
      props : {
        get entry() {
          return entries.get(id) ?? initial;
        },
        get position() {
          const { index } = entries.get(id) ?? initial;
          if (index === order[0]) return "first";
          return index === order.at(-1) ? "last" : "middle";
        },
        get headerLayout() {
          return headerLayout;
        },
        get inlineImageTools() {
          return inlineImageTools;
        },
        host,
        slots,
        readPreview,
        get checkout() {
          return checkout;
        },
        get comparison() {
          return comparison;
        },
        get github() {
          return github;
        },
        get contextUnavailable() {
          const { file, index } = entries.get(id) ?? initial;

          // Multi-page patches stay virtualized and cannot be expanded as one file.
          const pagedChange = github && file.status !== "A" && file.status !== "D"
            && (file.pages?.rows.length ?? 0) > 1 && !patches[index]?.omittedChanges;
          return Boolean(pagedChange) || missingContext.get(id) === contextKey;
        },
        get diffLayout() {
          return layout;
        },
        get imageLayoutOverride() {
          return imageLayouts.get(id);
        },
        get theme() {
          return theme;
        },
        onimagelayout(next: ImageLayout) {
          imageLayouts.set(id, next);
        },
        get binary() {
          return patches[(entries.get(id) ?? initial).index]?.binary ?? false;
        },
        get sizeChange() {
          return sizeChange((entries.get(id) ?? initial).index);
        },
        get modes() {
          return patches[(entries.get(id) ?? initial).index]?.modes ?? "";
        },
        get busy() {
          return busy;
        },
        onpreview() {
          pendingFocus = {
            id,
            preview: true,
          };
          onactivefile((entries.get(id) ?? initial).index);
          if (documentPreviews.has(id)) documentPreviews.delete(id);
          else documentPreviews.add(id);
          overrides.set(id, false);
          void tick().then(() => {
            scrollToFile(id, 0);
            restoreFocus();
          });
        },
        ontoggle() {
          overrides.set(id, !(entries.get(id) ?? initial).collapsed);
        },
        onreview,
        onstage,
      },
    }),
  });
}

function trackActiveFile(scrollTop: number, view: CodeView): void {
  const lastIndex = order.at(-1);
  if (lastIndex == null) return;

  const maximum = maximumScrollTop(view);
  const jumpTop = jumpedFile === null ? null : view.getTopForItem(jumpedFile);

  // Preserve a clicked file even when the jump is clamped at the end of the review.
  if (typeof jumpTop === "number"
    && Math.abs(scrollTop - Math.max(0, Math.min(maximum, jumpTop + jumpedFileOffset))) < 1) return;
  jumpedFile = null;

  if (maximum > 0 && scrollTop >= maximum - 1) {
    onactivefile(lastIndex);
    return;
  }

  // Use CodeView's logical positions so offscreen files and sticky headers don't affect the lookup.
  const viewportOffset = view.getHeight() * activeFileViewportFraction;
  const marker = scrollTop + viewportOffset;
  let low = 0;
  let high = order.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const top = view.getTopForItem(fileId(order[mid]));
    if (typeof top !== "number") return;
    if (top <= marker) low = mid + 1;
    else high = mid;
  }
  onactivefile(order[Math.max(0, low - 1)]);
}

onMount(() => {
  const fileStyles = new globalThis.CSSStyleSheet();
  fileStyles.replaceSync(streamStyles);
  const options: CodeViewOptions<undefined, undefined> = {
    itemMetrics,
    layout              : streamLayout,
    overflow            : "wrap",
    diffIndicators      : "classic",
    stickyHeaders       : true,
    hunkSeparators      : "line-info",
    renderHeaderPrefix  : (file, { item }) => headerSlot(item.id, "prefix"),
    renderHeaderFilenameSuffix(file, { item }) {
      const path = entries.get(item.id)?.file.path ?? "";
      const separator = path.lastIndexOf("/");
      if (separator === -1) return null;

      const directory = root.ownerDocument.createElement("bdi");
      const parentPath = path.slice(0, separator);
      directory.className = "block truncate text-[12px] font-normal text-muted";
      directory.textContent = parentPath;
      directory.title = parentPath;
      return directory;
    },
    renderHeaderMetadata: (file, { item }) => headerSlot(item.id, "metadata"),
    renderAnnotation    : (annotation, file, { item }) => slotsFor(item.id).body,
    onItemCollapsedChange(item, next) {
      overrides.set(item.id, next.collapsed === true);
      const previous = itemsById.get(item.id);
      if (previous) previous.item = next;
    },
    // eslint-disable-next-line max-params -- CodeView passes the item context as the fourth argument.
    onPostRender(host, instance, phase, { item }) {
      const id = item.id;
      const current = itemsById.get(id);
      const entry = entries.get(current?.owner ?? id);
      if (phase === "unmount") {
        if (current && entry?.file.pages) releasePage(current, entry.file);
        const line = mounted.get(id)?.line;
        if (line) void unmount(line);
        const controls = mounted.get(id)?.controls;
        if (controls) void unmount(controls);
        mounted.delete(id);
        return;
      }
      const shadow = host.shadowRoot;

      // Pierre renders removals first when it creates or replaces the header.
      const removedCount = shadow?.querySelector("[data-diffs-header] > [data-metadata] > [data-deletions-count]");
      const addedCount = removedCount?.nextElementSibling;
      if (removedCount && addedCount?.hasAttribute("data-additions-count")) removedCount.before(addedCount);

      if (phase === "mount") {
        if (shadow && !shadow.adoptedStyleSheets.includes(fileStyles)) shadow.adoptedStyleSheets.push(fileStyles);
        host.toggleAttribute("data-paged", !!entry?.file.pages);
        host.toggleAttribute("data-continuation", !!current?.page);
        host.toggleAttribute("data-inline-preview", current?.data.binary || current?.previewing || current?.empty);
        const initial = entries.get(id);
        if (initial) mountControls(host, initial);
      }
      if (current?.line && entry?.file.pages) {
        const slots = slotsFor(id);
        const record = mounted.get(id);
        if (record && !record.line && !item.collapsed) {
          record.line = mount(LongLineView, {
            target: slots.body,
            props : {
              line: current.line,
              file: entry.file,
              get layout() {
                return layout;
              },
            },
          });
        }
      } else if (current && entry?.file.pages) {
        void loadPage(current, entry.file);
      } else {
        void loadDiffContext(item);
      }
      if (pendingFocus?.id === id || retainedFocus) void tick().then(restoreFocus);
      if (hasScrolled && !activeFileSyncQueued) {
        activeFileSyncQueued = true;

        // CodeView measures newly rendered files before this microtask runs.
        globalThis.queueMicrotask(() => {
          activeFileSyncQueued = false;
          if (viewer) trackActiveFile(viewer.getScrollTop(), viewer);
        });
      }
    },
  };
  const view = new CodeView(options, getReviewWorkerPool());
  viewer = view;
  view.setup(root);
  const stopWheel = webkit ? syncWheelScroll(view) : null;
  const unsubscribe = view.subscribeToScroll((scrollTop) => {
    hasScrolled = true;
    trackActiveFile(scrollTop, view);
    onscroll();
    if (pendingFocus !== null) void tick().then(restoreFocus);
  });

  let previousEntries = new Map<string, ReviewEntry>();
  let previousLayout: DiffLayout | null = null;
  const stop = $effect.root(() => {
    $effect(() => {
      if (previousLayout !== layout) {
        imageLayouts.clear();
        previousLayout = layout;
      }
      view.setOptions({
        ...options,
        itemMetrics,
        diffStyle: layout,
        themeType: theme,
      });
    });
    $effect(() => {
      const next = entries;

      // Reset a manual override when a review mark changes. Clearing a mark opens the file.
      for (const [id, entry] of next) {
        const previous = previousEntries.get(id);
        if (!preserveViewedLayout && previous && previous.reviewed !== entry.reviewed) {
          if (entry.reviewed) overrides.delete(id);
          else overrides.set(id, false);
        }
      }
      previousEntries = next;
      const items: Array<CodeViewItem<undefined>> = [];
      for (const entry of next.values()) {
        const pages = entry.collapsed || entry.previewing ? null : entry.file.pages;
        const count = pages?.rows.length ?? 1;
        let wide = 0;
        for (let page = 0; page < count;) {
          const line = pages?.longLines?.[wide];
          if (line?.start === page) {
            items.push(itemFor(entry, page, line));
            page += line.count;
            wide++;
          } else {
            items.push(itemFor(entry, page));
            page++;
          }
        }
      }
      view.setItems(items);
      for (const [id, current] of itemsById) {
        const owner = next.get(current.owner);
        const visiblePages = owner?.collapsed || owner?.previewing ? 0 : owner?.file.pages?.rows.length ?? 0;
        if (owner && (!current.page || current.page < visiblePages)) continue;
        itemsById.delete(id);
        previews.delete(id);
        documentPreviews.delete(id);
        overrides.delete(id);
      }
    });
  });

  return () => {
    stop();
    stopWheel?.();
    unsubscribe();
    view.cleanUp();
    previews.clear();
    viewer = null;
  };
});

export function keepViewedLayout(): void {
  preserveViewedLayout = true;
  for (const [id, entry] of entries) overrides.set(id, entry.collapsed);
  void tick().then(() => {
    preserveViewedLayout = false;
  });
}

export function filePosition(index: number): FilePosition {
  const id = fileId(index);
  const top = viewer?.getTopForItem(id);
  return {
    offset   : viewer && typeof top === "number" ? viewer.getScrollTop() - top : 0,
    collapsed: overrides.get(id) ?? null,
  };
}

export async function restorePosition(index: number, offset: number, collapsed: boolean | null): Promise<void> {
  const id = fileId(index);
  if (collapsed !== null) {
    overrides.set(id, collapsed);
    await tick();
  }
  scrollToFile(id, offset);
}

export function jumpTo(index: number): void {
  const id = fileId(index);
  pendingFocus = {
    id,
    preview: false,
  };
  retainedFocus = null;
  scrollToFile(id, 0);
  restoreFocus();
}

export function fileShortcut(key: "j" | "k" | "v", selected: number): void {
  if (busy) return;
  if (key === "v") {
    onreview(selected);
    return;
  }
  const next = order[order.indexOf(selected) + (key === "j" ? 1 : -1)];
  if (typeof next !== "number") return;
  onactivefile(next);
  jumpTo(next);
}
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex (Allow keyboard scrolling of the file stream.) -->
<section class="file-stream min-h-0 min-w-0 overflow-auto overscroll-none [scrollbar-gutter:stable] focus-visible:-outline-offset-2
  [--diffs-font-family:var(--font-diff)] [&_[slot=header-filename-suffix]]:min-w-0
  [&_[slot=header-filename-suffix]]:flex-[1_1_0px]" class:webkit aria-label="File diffs" tabindex="0"
  bind:this={root} bind:clientWidth={paneWidth}></section>

<style>
  /* A fixed background image keeps WebKit painting the sticky header and the diff
     together when CodeView mounts or removes a neighboring file. */
  .file-stream.webkit {
    background-image: linear-gradient(transparent, transparent);
    background-attachment: fixed;
  }
</style>
