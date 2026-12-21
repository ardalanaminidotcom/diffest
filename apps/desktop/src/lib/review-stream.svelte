<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { ImageLayout } from "./image-viewer.js";
import type { ChangedFile, Comparison, DiffLayout, LongLine, WorktreePatch } from "./revisions.js";
import type { Theme } from "./theme.js";
import {
  type CodeViewItem,
  type CodeViewOptions,
  CodeView,
  DEFAULT_CODE_VIEW_FILE_METRICS,
} from "@pierre/diffs";
import { mount, onMount, tick, unmount } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { type FileCategory, generatedCategory } from "./category-settings.js";
import {
  type FileDetailsSource, type FilePreview, type GitHubFileReview, fileDetailsSource, fileName, readReviewFile,
} from "./file-details.js";
import LongLineView from "./long-line.svelte";
import { createPageReader, pagePlaceholder, plainPage } from "./patch-pages.js";
import { type ReviewPatch, hydrateReviewDiff } from "./patch.js";
import ReviewFile, { type ReviewEntry, type ReviewSlots } from "./review-file.svelte";
import { getReviewWorkerPool } from "./review-worker-pool.js";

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
const imageLayouts = new SvelteMap<string, ImageLayout>();
const itemsById = new Map<string, VersionedItem>();
const mounted = new Map<string, MountedFile>();
const readPatchPage = createPageReader();
const previews = new Map<string, FilePreview>();
let previewContext = "";
let root: HTMLElement;
let viewer: CodeView | null = null;
let pendingFocus: string | null = null;
let retainedFocus: HTMLElement | null = null;
let jumpedFile: string | null = null;
let jumpedFileOffset = 0;
let hasScrolled = false;
let preserveViewedLayout = false;
let activeFileSyncQueued = false;
const activeFileViewportFraction = 0.2;
const streamLayout = {
  gap          : 0,
  paddingTop   : 0,
  paddingBottom: 0,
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
    const button = mounted.get(pendingFocus)?.slots.prefix.querySelector<HTMLButtonElement>("[data-review-disclosure]");
    if (!button?.isConnected) return;
    button.focus({ preventScroll: true });
    if (button.ownerDocument.activeElement === button) pendingFocus = null;
  } else if (retainedFocus?.isConnected) {
    retainedFocus.focus({ preventScroll: true });
  }
  retainedFocus = null;
}

const contextKey = $derived(JSON.stringify([checkout, comparison?.start, comparison?.end, github]));

function readPreview(source: FileDetailsSource): FilePreview {
  if (previewContext !== contextKey) {
    previews.clear();
    previewContext = contextKey;
  }

  // Worktree entries use the patch fingerprint as their ID.
  const key = source.kind === "worktree" ? source.fingerprint : JSON.stringify(source);
  const cached = previews.get(key);
  if (cached) return cached;

  const request = readReviewFile(checkout, source);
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
  const { index, collapsed, file } = entry;
  const id = page ? `${ entry.id }/${ page }` : entry.id;
  const data = patches[index];
  const previous = itemsById.get(id);
  const sameFile = previous?.data === data && previous.contextKey === contextKey;
  if (sameFile && previous.item.collapsed === collapsed) return previous.item;

  const empty = !!line || file.pages?.rows[page] === 0;
  let content = data.item;
  if (sameFile) {
    content = previous.item;
  } else if (empty) {
    content = {
      type: "file",
      file: {
        name    : fileName(file.path),
        contents: "",
        lang    : "text",
      },
    };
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
  current.requestedContext = true;
  try {
    const details = await readReviewFile(checkout, source, true);
    const latest = itemsById.get(id);
    const active = entries.get(id);
    if (!details || !viewer || !latest || !active || latest.contextKey !== contextKey
      || current.contextKey !== contextKey || patches[active.index] !== current.data
      || latest.item.type !== "diff" || latest.item.fileDiff !== fileDiff) return;
    const hydrated = hydrateReviewDiff(fileDiff, details);
    if (!hydrated) return;
    const next = {
      ...latest.item,
      fileDiff: hydrated,
      version : (latest.item.version ?? 0) + 1,
    };
    latest.item = next;
    viewer.updateItem(next);
  } catch {
    // Keep the patch visible and allow retry on a later render.
    const latest = itemsById.get(id);
    if (latest?.contextKey === current.contextKey && latest.item.type === "diff"
      && latest.item.fileDiff === fileDiff) latest.requestedContext = false;
  }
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

  const height = view.getHeight();

  // Use logical scroll coordinates so a physical scroll page isn't mistaken for the end of the review.
  const contentHeight = view.getItemTopOffset() + view.getScrollHeight() + streamLayout.paddingBottom;
  const maximum = Math.max(0, contentHeight - height);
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
  const viewportOffset = height * activeFileViewportFraction;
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
  const binaryStyles = new globalThis.CSSStyleSheet();

  // Pierre gives an empty file one row. Keep it measurable for virtualization.
  binaryStyles.replaceSync(`
    [data-code] { grid-template-columns: 0 minmax(0, 1fr); }
    [data-gutter] { visibility: hidden; }
    [data-line], [data-column-number] { height: 1px; visibility: hidden; }
  `);
  const pageStyles = new globalThis.CSSStyleSheet();
  pageStyles.replaceSync("[data-deletions-count], [data-additions-count] { display: none; }");
  const continuationStyles = new globalThis.CSSStyleSheet();
  continuationStyles.replaceSync("[data-diffs-header] { display: none; }");
  const options: CodeViewOptions<undefined, undefined> = {
    // Include the 5px of padding and divider space on either side of the file.
    itemMetrics         : { diffHeaderHeight: DEFAULT_CODE_VIEW_FILE_METRICS.diffHeaderHeight + 10 },
    layout              : streamLayout,
    overflow            : "wrap",
    stickyHeaders       : true,
    hunkSeparators      : "line-info",
    renderHeaderPrefix  : (file, { item }) => headerSlot(item.id, "prefix"),
    renderHeaderFilenameSuffix(file, { item }) {
      const path = entries.get(item.id)?.file.path ?? "";
      const separator = path.lastIndexOf("/");
      if (separator === -1) return null;

      const directory = root.ownerDocument.createElement("bdi");
      const parentPath = path.slice(0, separator);
      directory.className = "block truncate font-normal text-muted";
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

      if (shadow && phase === "mount") {
        const extra = new Set([continuationStyles, binaryStyles, pageStyles]);
        const styles = shadow.adoptedStyleSheets.filter(sheet => !extra.has(sheet));
        if (entry?.file.pages) styles.push(pageStyles);
        if (current?.page) styles.push(continuationStyles);
        if (current?.data.binary || current?.empty) styles.push(binaryStyles);
        shadow.adoptedStyleSheets = styles;
      }
      if (phase === "mount") {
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
              line    : current.line,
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
      if (pendingFocus === id || retainedFocus) void tick().then(restoreFocus);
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
        const pages = entry.file.pages;
        const count = entry.collapsed ? 1 : pages?.rows.length ?? 1;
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
        const visiblePages = owner?.collapsed ? 0 : owner?.file.pages?.rows.length ?? 0;
        if (owner && (!current.page || current.page < visiblePages)) continue;
        itemsById.delete(id);
        previews.delete(id);
        overrides.delete(id);
      }
    });
  });

  return () => {
    stop();
    unsubscribe();
    view.cleanUp();
    previews.clear();
    viewer = null;
  };
});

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
  pendingFocus = id;
  retainedFocus = null;
  scrollToFile(id, 0);
  restoreFocus();
}
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex (Allow keyboard scrolling of the file stream.) -->
<section class="file-stream min-h-0 min-w-0 overflow-auto overscroll-none [scrollbar-gutter:stable] focus-visible:-outline-offset-2
  [--diffs-font-family:var(--font-diff)] [&_[slot=header-filename-suffix]]:min-w-0
  [&_[slot=header-filename-suffix]]:flex-[1_1_0px]" aria-label="File diffs" tabindex="0" bind:this={root}></section>
