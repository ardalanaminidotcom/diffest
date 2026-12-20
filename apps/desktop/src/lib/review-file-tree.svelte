<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { FileGroups, FileSidebarLayout } from "./category-settings.js";
import type { ReviewPatch } from "./patch.js";
import type { ChangedFile, WorktreePatch } from "./revisions.js";
import folder from "@iconify-icons/lucide/folder";
import folderOpen from "@iconify-icons/lucide/folder-open";
import { type FileTreeRowDecoration, type GitStatus, type GitStatusEntry, FileTree } from "@pierre/trees";
import { untrack } from "svelte";
import { formatSizeChange } from "./file-details.js";
import treeStyles from "./review-file-tree.css?raw";
import { type ReviewTreeData, type ReviewTreeRow, reviewTreeData } from "./review-tree-data.js";
import ViewedCheckbox from "./ui/viewed-checkbox.svelte";

interface Properties {
  layout: FileSidebarLayout;
  groups: FileGroups;
  paths: string[];
  files: ChangedFile[];
  worktree: WorktreePatch[] | null;
  patchSummaries: ReviewPatch[];
  selected: number | null;
  viewed: ReadonlySet<number>;
  disabled: boolean;
  sizeChange(index: number): number | null;
  onselect(index: number): void;
  onreview(indices: number[], checked: boolean): void;
}

interface MountedTree {
  tree: FileTree;
  data: ReviewTreeData;
  scheduleRows?(): void;
}

interface ViewedControl {
  key: string;
  row: ReviewTreeRow;
  top: number;
  end: number;
}

const {
  layout, groups, paths, files, worktree, patchSummaries, selected, viewed, disabled, sizeChange, onselect, onreview,
}: Properties = $props();
const hierarchyItemHeight = 32;
const flatItemHeight = 40;
const checkboxInset = 6;
const compactCountDigits = 2;
const countDigitWidth = 8;
const statusByCode: Readonly<Record<string, GitStatus>> = {
  A: "added",
  D: "deleted",
  M: "modified",
  R: "renamed",
  U: "untracked",
};
let host = $state<HTMLDivElement>();
let viewedLayer = $state<HTMLDivElement>();
let mounted = $state.raw<MountedTree>();
let controls = $state.raw<ViewedControl[]>([]);
let syncingSelection = false;

// Review toggles replace the patch objects. Keep expansion and scroll when the paths and groups match.
const structure = $derived.by(() => {
  const categories = [...groups].map(([category, subgroups]) => [category, [...subgroups]]);
  return JSON.stringify([layout, paths, categories]);
});

const sharedPaths = $derived.by(() => {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const path of paths) {
    if (seen.has(path)) duplicates.add(path);
    seen.add(path);
  }
  return duplicates;
});

function showStaging(row: ReviewTreeRow): boolean {
  return !row.directory && (layout === "flat" || sharedPaths.has(row.title));
}

function stagingLabel(index: number): string | undefined {
  const patch = worktree?.[index];
  return patch && (patch.side === "staged" ? "Staged" : "Unstaged");
}

function decoration(row: ReviewTreeRow): FileTreeRowDecoration | null {
  const parts: Array<{
    text: string;
    color: string;
  }> = [];
  const append = (text: string, color: string): void => {
    parts.push({
      text,
      color: `var(${ color })`,
    });
  };
  const index = row.index;
  let tooltip = "";
  if (typeof index === "number") {
    const staging = stagingLabel(index);
    const metadataStaging = showStaging(row) ? staging : "";
    if (metadataStaging) append(metadataStaging, "--ui-muted");
    const delta = patchSummaries[index]?.binary ? sizeChange(index) : null;
    if (delta !== null) {
      const color = delta < 0 ? "--ui-added-ink" : delta > 0 ? "--ui-removed-ink" : "--ui-muted";
      append(formatSizeChange(delta), color);
      const exact = `Net file size change: ${ formatSizeChange(delta, true) }`;
      tooltip = metadataStaging ? `${ metadataStaging }, ${ exact }` : exact;
    }
    if (files[index]?.status === "T") append("T", "--ui-muted");
  }
  let added = 0;
  let removed = 0;
  for (const fileIndex of row.indices) {
    added += patchSummaries[fileIndex]?.added ?? 0;
    removed += patchSummaries[fileIndex]?.removed ?? 0;
  }
  if (added) append(`+${ added.toLocaleString("en") }`, "--ui-added-ink");
  if (removed) append(`-${ removed.toLocaleString("en") }`, "--ui-removed-ink");
  if (parts.length === 0) return null;
  const text = parts.map(part => part.text).join(" ");
  return {
    text,
    title: tooltip || text,
    parts,
  };
}

function selectedKey(data: ReviewTreeData): string | undefined {
  if (selected === null) return;
  return data.fileKeys[selected];
}

function setSelection(tree: FileTree, key: string | undefined): void {
  syncingSelection = true;
  try {
    for (const path of tree.getSelectedPaths()) {
      if (path === key) continue;
      tree.getItem(path)?.deselect();
    }

    if (key && !tree.getItem(key)?.isSelected()) tree.getItem(key)?.select();
  } finally {
    syncingSelection = false;
  }
}

function folderImage(icon: typeof folder): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${ icon.body }</svg>`;
  return `url("data:image/svg+xml,${ encodeURIComponent(svg) }")`;
}

function followRows(viewport: HTMLElement, data: ReviewTreeData): {
  schedule(): void;
  stop(): void;
} {
  let frame = 0;
  const position = (): void => {
    frame = 0;
    const { top, bottom, right } = viewport.getBoundingClientRect();
    const next = new Map<string, ViewedControl>();
    let coveredTop = top;
    const buttons = viewport.querySelectorAll<HTMLButtonElement>("button[data-item-path]:not([data-item-parked])");
    for (const element of buttons) {
      const key = element.dataset.itemPath ?? "";
      const row = data.rows.get(key);
      if (!row) continue;
      element.dataset.reviewKind = row.kind;
      const index = row.index;
      const staging = typeof index === "number" ? stagingLabel(index) : "";
      const before = typeof index === "number" ? files[index]?.previousPath : null;
      const title = before ? `${ before } → ${ row.title }` : row.title;
      if (element.title !== title) element.title = title;
      element.toggleAttribute("data-review-staging", Boolean(staging && showStaging(row)));

      // Pierre reuses row elements when the visible range changes.
      const content = element.querySelector("[data-item-section='content']");
      const fileCount = row.kind === "file" ? null : row.indices.length;
      if (fileCount === null) content?.removeAttribute("data-file-count");
      else content?.setAttribute("data-file-count", String(fileCount));
      const attribute = "data-review-directory";
      if (row.directory) {
        const subtitle = staging ? `${ staging } · ${ row.directory }` : row.directory;
        if (content?.getAttribute(attribute) !== subtitle) content?.setAttribute(attribute, subtitle);
      } else {
        content?.removeAttribute(attribute);
      }

      if ("ariaControlsElements" in element) {
        const diff = typeof index === "number" ? element.ownerDocument.querySelector(`#file-review-${ index }`) : null;
        if ((element.ariaControlsElements?.[0] ?? null) !== diff) element.ariaControlsElements = diff ? [diff] : null;
      }
      const annotation = element.querySelector<HTMLElement>("[data-item-section='decoration'] [title]")?.title;
      const defaultSummary = fileCount === null
        ? element.querySelector<HTMLElement>("[data-item-section='git'] [title]")?.title
        : `${ fileCount } changed file${ fileCount === 1 ? "" : "s" }`;
      const rowSummary = typeof index === "number" && files[index]?.status === "T" ? "Type changed" : defaultSummary;
      const filePath = typeof index === "number" && title !== row.name ? title : "";
      const stage = showStaging(row) ? "" : staging;
      const description = [filePath, rowSummary, stage, annotation].filter(Boolean).join(", ");
      element.setAttribute("aria-description", description);

      const bounds = element.getBoundingClientRect();
      const halfHeight = bounds.height / 2;
      const center = bounds.top + halfHeight;
      const minimum = coveredTop;
      if (element.hasAttribute("data-file-tree-sticky-row")) coveredTop = Math.max(coveredTop, bounds.bottom);
      if (center < minimum || center >= bottom || next.has(key)) continue;
      const remaining = right - bounds.right;
      next.set(key, {
        key,
        row,
        top: center - top,
        end: remaining + checkboxInset,
      });
    }
    controls = [...next.values()];
  };
  const schedule = (): void => {
    frame ||= globalThis.requestAnimationFrame(position);
  };
  const observer = new globalThis.MutationObserver(schedule);
  observer.observe(viewport, {
    childList      : true,
    subtree        : true,
    attributes     : true,
    attributeFilter: ["style", "data-item-path", "title"],
  });
  const resize = new globalThis.ResizeObserver(schedule);
  resize.observe(viewport);
  viewport.addEventListener("scroll", schedule, { passive: true });

  // Read and mark the initial rows before the first paint, then follow virtualized and sticky rows.
  position();
  return {
    schedule,
    stop() {
      globalThis.cancelAnimationFrame(frame);
      observer.disconnect();
      resize.disconnect();
      viewport.removeEventListener("scroll", schedule);
    },
  };
}

$effect(() => {
  if (!host || !viewedLayer || !structure) return;
  const container = host;
  const overlay = viewedLayer;
  return untrack(() => {
    const data = reviewTreeData(groups, paths, layout);
    const itemHeight = layout === "flat" ? flatItemHeight : hierarchyItemHeight;
    const positions = new Map([...data.rows.keys()].map((key, index) => [key, index]));
    const initial = selectedKey(data);
    const tree = new FileTree({
      paths                  : data.paths,
      sort                   : (left, right) => (positions.get(left.path) ?? 0) - (positions.get(right.path) ?? 0),
      initialExpansion       : "open",
      initialSelectedPaths   : initial ? [initial] : [],
      flattenEmptyDirectories: true,
      stickyFolders          : true,
      itemHeight,
      icons                  : "complete",
      unsafeCSS              : treeStyles,
      labels                 : {
        formatName     : (name, key) => data.rows.get(key)?.name ?? name,
        gitStatusTitles: { untracked: "Conflicted" },
      },
      onSelectionChange() {
        if (!syncingSelection) setSelection(tree, untrack(() => selectedKey(data)));
      },
    });
    tree.render({ containerWrapper: container });
    const hostElement = tree.getFileTreeContainer();
    hostElement?.style.setProperty("--review-folder-icon", folderImage(folder));
    hostElement?.style.setProperty("--review-open-folder-icon", folderImage(folderOpen));

    // Size the shared column for the full review so filtering never moves the status letters.
    const digits = String(paths.length).length;
    if (digits > compactCountDigits) hostElement?.style.setProperty("--trees-git-lane-width-override", `${ digits * countDigitWidth }px`);

    const viewport = hostElement?.shadowRoot?.querySelector<HTMLElement>("[data-file-tree-virtualized-scroll]");
    const rows = viewport && followRows(viewport, data);
    const activateFile = (event: Event): void => {
      if (event instanceof globalThis.KeyboardEvent && event.key !== "Enter" && event.key !== " ") return;
      const target = event.target;
      if (!(target instanceof globalThis.Element)) return;
      const key = target.closest<HTMLElement>("button[data-item-path]")?.dataset.itemPath;
      const index = data.rows.get(key ?? "")?.index;
      if (typeof index !== "number") return;

      // The review stream owns focus after opening a file. Folder actions stay with the tree.
      event.preventDefault();
      event.stopPropagation();
      onselect(index);
    };
    const scrollViewed = (event: WheelEvent): void => {
      if (!viewport || event.ctrlKey || !event.deltaY) return;
      const previous = viewport.scrollTop;
      const unit = event.deltaMode === globalThis.WheelEvent.DOM_DELTA_LINE
        ? itemHeight
        : event.deltaMode === globalThis.WheelEvent.DOM_DELTA_PAGE ? viewport.clientHeight : 1;
      viewport.scrollTop += event.deltaY * unit;
      if (viewport.scrollTop !== previous) event.preventDefault();
    };
    viewport?.addEventListener("click", activateFile, true);
    viewport?.addEventListener("keydown", activateFile, true);
    overlay.addEventListener("wheel", scrollViewed, { passive: false });
    mounted = {
      tree,
      data,
      scheduleRows: rows?.schedule,
    };
    return () => {
      rows?.stop();
      viewport?.removeEventListener("click", activateFile, true);
      viewport?.removeEventListener("keydown", activateFile, true);
      overlay.removeEventListener("wheel", scrollViewed);
      tree.cleanUp();
      hostElement?.remove();
    };
  });
});

$effect(() => {
  if (!mounted) return;
  const { tree, data } = mounted;
  const key = selectedKey(data);
  setSelection(tree, key);
  if (key) {
    tree.scrollToPath(key, {
      offset: "nearest",
      focus : false,
    });
  }
});

$effect(() => {
  if (!mounted) return;
  const { tree, data } = mounted;
  const git: GitStatusEntry[] = [];
  for (const [index, file] of files.entries()) {
    const status = statusByCode[file.status];
    const path = data.fileKeys[index];
    if (!path || !status) continue;
    git.push({
      path,
      status,
    });
  }
  tree.setGitStatus(git);
});

$effect(() => {
  if (!mounted) return;
  const { tree, data } = mounted;
  const decorations = new Map<string, FileTreeRowDecoration>();
  for (const [path, row] of data.rows) {
    const annotation = decoration(row);
    if (annotation) decorations.set(path, annotation);
  }
  tree.setRowDecoration(({ item }) => decorations.get(item.path) ?? null);

  // Worktree staging labels can change while the file and its decoration stay the same.
  mounted.scheduleRows?.();
});
</script>

<nav aria-label="Changed files" class="relative isolate mb-[8px] min-h-24 flex-1">
  <div bind:this={host} class="review-tree-host absolute inset-0 isolate" data-review-tree></div>
  <div bind:this={viewedLayer} class="pointer-events-none absolute inset-0 z-1 overflow-clip" role="group"
    aria-label="Mark files and groups as viewed">
    {#each controls as { key, row, top, end } (key)}
      {@const count = row.indices.filter(index => viewed.has(index)).length}
      {@const staging = row.index === undefined ? undefined : stagingLabel(row.index)}
      {@const label = staging ? `${ row.viewedLabel } (${ staging })` : row.viewedLabel}
      <span class="pointer-events-auto absolute flex -translate-y-1/2" style:top={`${ top }px`} style:inset-inline-end={`${ end }px`}>
        <ViewedCheckbox label={`Viewed: ${ label }`}
          checked={count === row.indices.length} mixed={count > 0 && count < row.indices.length}
          {disabled} onchange={checked => onreview(row.indices, checked)} />
      </span>
    {/each}
  </div>
</nav>
