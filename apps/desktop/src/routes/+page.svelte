<script lang="ts">
import type {
  ChangedFile,
  CommitReviewProgress,
  Comparison,
  ComparisonSession,
  ComparisonUpdate,
  DiffLayout,
  Project,
  Registration,
  ReviewSelection,
  ReviewTab,
  Revisions,
  StageWorktreePatchResult,
  WorktreePatch,
} from "../lib/revisions.js";
import { invoke } from "@tauri-apps/api/core";
import { onMount, tick } from "svelte";
import CategorizedFileTree from "../lib/categorized-file-tree.svelte";
import {
  type Categorization,
  type CategoryRuleDraft,
  type FileCategory,
  groupFiles,
} from "../lib/category-settings.js";
import CategorySettings from "../lib/category-settings.svelte";
import { fileName } from "../lib/file-details.js";
import { parseReviewPatch } from "../lib/patch.js";
import ReviewSelector from "../lib/review-selector.svelte";
import ReviewStream from "../lib/review-stream.svelte";
import SidebarResizer from "../lib/sidebar-resizer.svelte";
import WorktreePicker from "../lib/worktree-picker.svelte";

const statusLabels: Record<string, string> = {
  A: "Added",
  D: "Deleted",
  M: "Modified",
  R: "Renamed",
  T: "Type changed",
  U: "Conflicted",
};

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
type OpenReview
  = | {
    kind: "comparison";
    comparison: Comparison;
    progress: CommitReviewProgress | null;
    selection: ReviewSelection;
  }
  | {
    kind: "worktree";
    patches: WorktreePatch[];
  };

interface CategorizedFiles {
  checkout: string | null;
  paths: string[];
  categories: FileCategory[];
}

interface ParsedFile {
  file: ChangedFile;
  patch: ReturnType<typeof parseReviewPatch>;
}
/* eslint-enable @stylistic/key-spacing */

function samePaths(first: string[], second: string[]): boolean {
  return first.length === second.length && first.every((path, index) => path === second[index]);
}

let projects = $state<Project[]>([]);
let checkoutHomePrefix = $state<string | null>(null);
let activeCheckout = $state("");
let activeProjectId = $state<number>();
const lastCheckouts = new Map<number, string>();
let revisions = $state<Revisions>();
let reviewTab = $state<ReviewTab>("worktree");
let selectedCommit = $state("");
let range = $state<ReviewSelection>({
  base  : "",
  target: "HEAD",
  mode  : "between",
});
let fetchStatus = $state("");
let openReviewState = $state<OpenReview | null>(null);
let comparison = $derived(openReviewState?.kind === "comparison" ? openReviewState.comparison : null);
let review = $derived(openReviewState?.kind === "comparison" ? openReviewState.progress : null);
let worktreeReview = $derived(openReviewState?.kind === "worktree" ? openReviewState.patches : null);
let reviewedFiles = $derived(new Set(review?.reviewedFiles));
let defaultLayout = $state<DiffLayout>("unified");
let layoutOverride = $state<DiffLayout | null>(null);
let layout = $derived(layoutOverride ?? defaultLayout);
let activeFileIndex = $state<number | null>(null);
let reviewSession = $state(0);
let files = $derived(worktreeReview ?? comparison?.files ?? []);
let mainCheckout = $derived(projects.find(project => project.id === activeProjectId)?.mainCheckout ?? null);
let paths = $derived(files.map(file => file.path));
let categorizedFiles = $state.raw<CategorizedFiles>();
const categories = $derived(categorizedFiles?.checkout === mainCheckout && samePaths(categorizedFiles.paths, paths)
  ? categorizedFiles.categories
  : null);
const groups = $derived(groupFiles(paths, categories ?? []));
const orderedIndices = $derived([...groups.values()].flatMap(subgroups => [...subgroups.values()].flat()));
const selectedIndex = $derived(activeFileIndex ?? orderedIndices[0] ?? 0);
const selectedWorktreePatch = $derived(worktreeReview?.[selectedIndex]);
let error = $state("");
let busy = $state(false);
let comparisonUpdate = $state<ComparisonUpdate>("current");
const comparisonUpdateInterval = 5000;
let checkingUpdate = false;
let filesCollapsed = $state(false);
const filesAction = $derived(filesCollapsed ? "Open Files sidebar" : "Collapse Files sidebar");
let projectsCollapsed = $state(false);
const projectsAction = $derived(projectsCollapsed ? "Open Projects sidebar" : "Collapse Projects sidebar");
const projectsDefaultWidth = 256;
const projectsMinWidth = 160;
const projectsWidthLimit = 360;
const projectsWindowShare = 0.3;
const filesDefaultWidth = 272;
const filesMinWidth = 208;
const filesWidthLimit = 440;
const filesWindowShare = 0.38;
let windowWidth = $state(0);

function sidebarMaxWidth(defaultWidth: number, limit: number, windowShare: number): number {
  // Calculate from the window so toggling either sidebar leaves the other width alone.
  return Math.max(defaultWidth, Math.min(limit, Math.floor(windowWidth * windowShare)));
}

const projectsMaxWidth = $derived(sidebarMaxWidth(projectsDefaultWidth, projectsWidthLimit, projectsWindowShare));
const filesMaxWidth = $derived(sidebarMaxWidth(filesDefaultWidth, filesWidthLimit, filesWindowShare));
let preferredProjectsWidth = $state(projectsDefaultWidth);
let preferredFilesWidth = $state(filesDefaultWidth);
const projectsWidth = $derived(Math.min(preferredProjectsWidth, projectsMaxWidth));
const filesWidth = $derived(Math.min(preferredFilesWidth, filesMaxWidth));
let settingsOpen = $state(false);
let settingsFileIndex: number | null = null;
const drafts: Record<string, CategoryRuleDraft | null> = {};
let settingsAnnouncement = $state("");
let settingsButton: HTMLButtonElement | undefined = $state();
let pendingSettingsRead = 0;
let categorizedCheckout: string | null | undefined;
let categorizedPaths: string[] = [];
let reviewStream: ReturnType<typeof ReviewStream> | undefined = $state();
const activeProject = $derived(projects.find(project => project.id === activeProjectId));
let patchCache: ParsedFile[] = [];
const patchSummaries = $derived.by(() => {
  patchCache = files.map((file, index) => {
    const previous = patchCache.at(index);
    if (previous?.file.patch === file.patch && previous.file.path === file.path
      && previous.file.previousPath === file.previousPath) return previous;
    return {
      file,
      patch: parseReviewPatch(file),
    };
  });
  return patchCache.map(({ patch }) => patch);
});
const lineTotals = $derived(patchSummaries.reduce((totals, patch) => ({
  added  : totals.added + patch.added,
  removed: totals.removed + patch.removed,
}), {
  added  : 0,
  removed: 0,
}));
const reviewedWorktreeCount = $derived(worktreeReview?.filter(patch => patch.reviewed).length);
const reviewedFileCount = $derived(reviewedWorktreeCount ?? review?.summary.reviewedCount ?? 0);

function toggleProjects(): void {
  projectsCollapsed = !projectsCollapsed;
}

async function loadReviewSettings(checkout: string | null, filePaths: string[]): Promise<void> {
  const request = ++pendingSettingsRead;
  try {
    const settings = await invoke<Categorization>("read_category_settings", {
      mainCheckout: checkout,
      paths       : filePaths,
    });
    if (request !== pendingSettingsRead) return;

    categorizedFiles = {
      checkout,
      paths     : filePaths,
      categories: settings.categories,
    };
    defaultLayout = settings.defaultDiffLayout ?? "unified";
    settingsAnnouncement = [settings.global.error, settings.project?.error].filter(Boolean).join(" ");
  } catch (error_) {
    if (request === pendingSettingsRead) {
      categorizedFiles = {
        checkout,
        paths     : filePaths,
        categories: categories ?? [],
      };
      settingsAnnouncement = String(error_);
    }
  }
}

function refreshReviewSettings(): Promise<void> {
  return loadReviewSettings(mainCheckout, paths);
}

$effect(() => {
  const checkout = mainCheckout;
  const filePaths = paths;
  if (categorizedCheckout === checkout && samePaths(categorizedPaths, filePaths)) return;

  categorizedCheckout = checkout;
  categorizedPaths = filePaths;
  void loadReviewSettings(checkout, filePaths);
});

function openSettings(): void {
  settingsFileIndex = files.length > 0 ? selectedIndex : null;
  settingsOpen = true;
}

async function closeSettings(): Promise<void> {
  settingsOpen = false;
  await tick();
  const selected = settingsFileIndex;
  if (selected !== null && selected < files.length && selectedIndex !== selected) activeFileIndex = selected;

  settingsFileIndex = null;
  settingsButton?.focus({ preventScroll: true });
}

function startFileStream(): void {
  activeFileIndex = null;
  reviewSession++;
}

function jumpToFile(index: number): void {
  activeFileIndex = index;
  reviewStream?.jumpTo(index);
}

async function run(action: () => Promise<void>): Promise<void> {
  if (busy) return;

  busy = true;
  error = "";
  try {
    await action();
  } catch (error_) {
    error = String(error_);
  } finally {
    busy = false;
  }
}

async function checkComparisonUpdate(): Promise<void> {
  const current = openReviewState;
  const session = reviewSession;
  if (checkingUpdate || current?.kind !== "comparison" || comparisonUpdate === "branch_deleted") return;

  checkingUpdate = true;
  try {
    const status = await invoke<ComparisonUpdate>("comparison_update", {
      checkout : activeCheckout,
      selection: current.selection,
      base     : current.comparison.base,
      end      : current.comparison.end,
    });
    if (session === reviewSession) comparisonUpdate = status;
  } catch {
    // Keep the last known state when Git is temporarily unavailable.
  } finally {
    checkingUpdate = false;
  }
}

function checkoutLabel(path: string): string {
  if (!checkoutHomePrefix) return path;
  if (path === checkoutHomePrefix.slice(0, -1) || path === checkoutHomePrefix) return "~";
  return path.startsWith(checkoutHomePrefix) ? `~${ path.slice(checkoutHomePrefix.length - 1) }` : path;
}

onMount(() => {
  void run(async () => {
    [projects, checkoutHomePrefix] = await Promise.all([
      invoke<Project[]>("list_projects"),
      invoke<string | null>("checkout_home_prefix").catch(() => null),
    ]);
  });
  const timer = globalThis.setInterval(() => void checkComparisonUpdate(), comparisonUpdateInterval);
  return () => globalThis.clearInterval(timer);
});

async function leaveReview(): Promise<void> {
  if (openReviewState?.kind === "comparison") await invoke("leave_comparison_review");
  comparisonUpdate = "current";
  openReviewState = null;
  layoutOverride = null;
  startFileStream();
}

function readReviewLayout(path: string, id: number | null): Promise<DiffLayout | null> {
  return invoke("read_review_layout", {
    checkout: path,
    id,
  });
}

function showWorktreeReview(patches: WorktreePatch[], side = selectedWorktreePatch?.side): void {
  const selected = selectedWorktreePatch;
  const pathBytes = selected?.pathBytes?.join(",");
  const index = patches.findIndex((patch) => {
    const samePath = patch.path === selected?.path && patch.pathBytes?.join(",") === pathBytes;
    return patch.side === side && samePath;
  });
  if (activeFileIndex !== null) activeFileIndex = index === -1 ? null : index;
  openReviewState = {
    kind: "worktree",
    patches,
  };
}

function showComparison(session: ComparisonSession, preserveLayout = false): void {
  const { progress, selection, update, layout: override, ...displayed } = session;
  layoutOverride = override ?? (preserveLayout ? layoutOverride : null);
  openReviewState = {
    kind      : "comparison",
    comparison: displayed,
    progress  : progress ?? null,
    selection,
  };
  comparisonUpdate = update;
  startFileStream();
}

async function displayRange(next: ReviewSelection, refresh = false): Promise<void> {
  if (next.base) {
    const selection = refresh && openReviewState?.kind === "comparison" ? openReviewState.selection : null;
    const session = await invoke<ComparisonSession>("compare_revisions", {
      checkout: activeCheckout,
      base    : selection?.base ?? next.base,
      target  : selection?.target ?? next.target,
      mode    : next.mode,
      ...refresh ? { refresh: true } : {},
    });
    showComparison(session, refresh);
  }
  range = next;
}

async function displayCommit(commit: string): Promise<void> {
  if (commit) {
    const session = await invoke<ComparisonSession>("open_commit", {
      checkout: activeCheckout,
      commit,
    });
    showComparison(session, commit === selectedCommit);
  }
  selectedCommit = commit;
}

async function displayWorktree(): Promise<void> {
  const patches = await invoke<WorktreePatch[]>("open_worktree_review", { checkout: activeCheckout });
  layoutOverride = patches.length > 0 ? await readReviewLayout(activeCheckout, null) : null;
  showWorktreeReview(patches);
}

async function updateRevisions(): Promise<void> {
  revisions = await invoke<Revisions>("open_worktree", { checkout: activeCheckout });
}

async function loadCommitReview(): Promise<void> {
  await updateRevisions();
  const commits = revisions?.commits ?? [];
  const selected = commits.find(commit => commit.id === selectedCommit) ?? commits[0];
  if (!selected) await leaveReview();
  await displayCommit(selected?.id ?? "");
}

function selectReviewTab(tab: ReviewTab): void {
  if (tab === reviewTab) return;

  void run(async () => {
    await leaveReview();
    reviewTab = tab;

    if (tab === "range") {
      if (!revisions?.commits.length) await updateRevisions();
      await displayRange(range);
      return;
    }
    await (tab === "worktree" ? displayWorktree() : loadCommitReview());
  });
}

function compare(next: ReviewSelection): void {
  void run(() => displayRange(next));
}

function chooseCommit(commit: string): void {
  if (commit !== selectedCommit || !comparison) void run(() => displayCommit(commit));
}

async function showCheckout(checkout: string, projectId: number, nextRevisions: Revisions): Promise<void> {
  await leaveReview();
  filesCollapsed = false;
  revisions = nextRevisions;
  activeCheckout = checkout;
  fetchStatus = "";
  activeProjectId = projectId;
  lastCheckouts.set(projectId, checkout);
  const { defaultBranch, currentBranch } = nextRevisions;
  const base = defaultBranch === currentBranch ? "" : defaultBranch ?? "";
  range = {
    base,
    target: "HEAD",
    mode  : base ? "divergence" : "between",
  };
  selectedCommit = "";
  reviewTab = base ? "range" : "worktree";

  await (reviewTab === "range" ? displayRange(range) : displayWorktree());
}

async function openWorktree(checkout: string, projectId: number): Promise<void> {
  const nextRevisions = await invoke<Revisions>("open_worktree", { checkout });
  await showCheckout(checkout, projectId, nextRevisions);
}

function openProject(project: Project): void {
  if (project.id === activeProjectId || project.worktrees.length === 0) return;

  const remembered = project.worktrees.find(item => item.path === lastCheckouts.get(project.id));
  const candidates = new Set([remembered?.path, project.mainCheckout, ...project.worktrees.map(item => item.path)]);
  void run(async () => {
    let openError: unknown;
    for (const checkout of candidates) {
      if (!checkout) continue;

      let nextRevisions: Revisions;
      try {
        // eslint-disable-next-line no-await-in-loop -- Stop after the first checkout that opens.
        nextRevisions = await invoke<Revisions>("open_worktree", { checkout });
      } catch (checkoutError) {
        openError = checkoutError;
        continue;
      }
      return showCheckout(checkout, project.id, nextRevisions);
    }
    throw openError;
  });
}

function addProject(): void {
  void run(async () => {
    const registration = await invoke<Registration | null>("register_project");
    if (registration === null) return;
    const { project } = registration;
    projects = [...projects.filter(item => item.id !== project.id), project]
      .toSorted((first, second) => first.id - second.id);
    await openWorktree(registration.checkout, project.id);
  });
}

function reviewStatus(fileCount: number, reviewedCount: number): string {
  return fileCount === reviewedCount ? "Reviewed" : `${ reviewedCount } of ${ fileCount } reviewed`;
}

function markFile(displayed: Comparison, fileIndex: number): void {
  void run(async () => {
    const current = openReviewState;
    if (current?.kind !== "comparison" || comparisonUpdate === "branch_deleted") return;

    const progress = current.progress
      ? await invoke<CommitReviewProgress | null>("set_commit_file_reviewed", {
          checkout: activeCheckout,
          id      : current.progress.summary.id,
          fileIndex,
          reviewed: !reviewedFiles.has(fileIndex),
        })
      : await invoke<CommitReviewProgress>("start_commit_review", {
          checkout  : activeCheckout,
          comparison: displayed,
          selection : current.selection,
          layout    : layoutOverride,
          fileIndex,
        });
    openReviewState = {
      ...current,
      progress,
    };
  });
}

function fetchBranches(): void {
  void run(async () => {
    fetchStatus = "Fetching…";
    try {
      revisions = await invoke<Revisions>("fetch_revisions", { checkout: activeCheckout });
      fetchStatus = "Branches updated.";
    } catch (error_) {
      fetchStatus = String(error_);

      // Another remote may have succeeded before Git reported the error.
      revisions = await invoke<Revisions>("open_worktree", { checkout: activeCheckout }).catch(() => revisions);
    }
    await checkComparisonUpdate();
  });
}

function refreshComparison(): void {
  void run(async () => {
    if (reviewTab === "worktree") await displayWorktree();
    else if (reviewTab === "commit") await loadCommitReview();
    else if (range.base) await displayRange(range, !!comparison);
    else await updateRevisions();
  });
}

function switchLayout(next: DiffLayout): void {
  if (next === layout) return;

  void run(async () => {
    const hasSavedReview = review && comparisonUpdate !== "branch_deleted";
    if (hasSavedReview || worktreeReview) {
      await invoke("set_review_layout", {
        checkout: activeCheckout,
        id      : review?.summary.id ?? null,
        layout  : next,
      });
    }
    layoutOverride = next;
  });
}

function markWorktreePatch(patch: WorktreePatch): void {
  void run(async () => {
    const patches = await invoke<WorktreePatch[]>("set_worktree_patch_reviewed", {
      checkout   : activeCheckout,
      fingerprint: patch.fingerprint,
      reviewed   : !patch.reviewed,
    });
    showWorktreeReview(patches);
  });
}

function toggleFileReviewed(index: number): void {
  const patch = worktreeReview?.[index];
  if (patch) markWorktreePatch(patch);
  else if (comparison) markFile(comparison, index);
}

function stageWorktreePatch(patch: WorktreePatch): void {
  void run(async () => {
    const result = await invoke<StageWorktreePatchResult>("stage_worktree_patch", {
      checkout   : activeCheckout,
      fingerprint: patch.fingerprint,
    });
    const selected = selectedWorktreePatch;
    const side = !result.error && selected?.fingerprint === patch.fingerprint ? "staged" : selected?.side;
    showWorktreeReview(result.patches, side);
    error = result.error ?? "";
  });
}
</script>

<svelte:window bind:innerWidth={windowWidth} onfocus={() => {
  void refreshReviewSettings();
  void checkComparisonUpdate();
}} />

<main class={[
  "grid h-dvh grid-rows-[auto_minmax(0,1fr)] transition-[grid-template-columns] duration-260 ease-sidebar motion-reduce:transition-none",
  "[--toolbar-height:3.9rem] has-[[data-resizing]]:transition-none",
  projectsCollapsed ? "grid-cols-[0px_minmax(0,1fr)]" : "grid-cols-[var(--projects-width)_minmax(0,1fr)]",
]} style:--projects-width={`${ projectsWidth }px`} inert={settingsOpen}>
  <header class="app-bar relative z-4 col-start-2 row-start-1 box-border grid min-h-(--toolbar-height) min-w-0 grid-cols-[minmax(0,1fr)_auto]
    content-center items-center gap-x-[0.45rem] border-be border-divider bg-toolbar px-[0.9rem] py-[0.35rem] [--project-name-max-width:min(14rem,17vw)]">
    <div class="flex min-w-0 items-center gap-[0.45rem] wrap-toolbar:flex-wrap">
      <button class="control workspace-button flex-none p-[0.23rem] text-[0.85rem] text-accent enabled:hover:bg-toolbar" type="button" aria-controls="projects"
        aria-expanded={!projectsCollapsed} aria-label={projectsAction} title={projectsAction} onclick={toggleProjects}>
        <svg class="toolbar-icon" aria-hidden="true" viewBox="0 0 16 16" fill="none"><rect x="2" y="3" width="12" height="10" rx="2" /><path d="M6 3v10" /></svg>
      </button>
      {#if activeProject}
        {@const project = activeProject}
        <span class="max-w-(--project-name-max-width) truncate text-muted" title={project.name}>{project.name}</span>
        <WorktreePicker {project} checkout={activeCheckout} {checkoutLabel} {busy}
          onselect={path => { void run(() => openWorktree(path, project.id)); }} />
      {:else}
        <span class="truncate text-muted">Local Git review</span>
      {/if}
      <div class="ms-auto flex min-w-0 shrink items-center gap-[0.45rem] wrap-toolbar:flex-wrap">
        {#if revisions}
          {#if comparisonUpdate === "available" || comparisonUpdate === "branch_deleted"}
            <span class="text-[0.75rem] whitespace-nowrap text-accent" role="status">
              {comparisonUpdate === "available" ? "Update available" : "Branch deleted"}
            </span>
          {/if}
          <button id="worktree-review" class="control workspace-button grid size-8 flex-none place-items-center p-0 enabled:hover:bg-toolbar" type="button" onclick={refreshComparison}
            aria-label="Refresh review" title="Refresh review" disabled={busy || comparisonUpdate === "branch_deleted"}>
            <svg class="toolbar-icon" aria-hidden="true" viewBox="0 0 16 16" fill="none"><path d="M13 7a5 5 0 1 0-.5 4M13 3v4H9" /></svg>
          </button>
        {/if}
        {#if files.length}
          <div class="box-border flex h-8 rounded-[5px] border border-divider" role="group" aria-label="Diff layout">
            <button class="control workspace-button rounded-none border-0 bg-transparent text-[0.85rem] aria-pressed:bg-selection aria-pressed:text-accent"
              type="button" aria-pressed={layout === "unified"} onclick={() => switchLayout("unified")} disabled={busy}>
              Unified
            </button>
            <button class="control workspace-button rounded-none border-0 border-s border-divider bg-transparent text-[0.85rem] aria-pressed:bg-selection aria-pressed:text-accent"
              type="button" aria-pressed={layout === "split"} onclick={() => switchLayout("split")} disabled={busy}>
              Split
            </button>
          </div>
        {/if}
      </div>
    </div>
    {#if revisions}
      <button class="control workspace-button grid size-8 place-items-center p-0 enabled:hover:bg-toolbar aria-expanded:bg-selection aria-expanded:text-accent"
        type="button" aria-controls="changed-files"
        aria-expanded={!filesCollapsed} aria-label={filesAction} title={filesAction}
        onclick={(event) => {
          event.currentTarget.focus();
          filesCollapsed = !filesCollapsed;
        }}>
        <svg class="toolbar-icon" aria-hidden="true" viewBox="0 0 16 16" fill="none"><rect x="2" y="3" width="12" height="10" rx="2" /><path d="M10 3v10" /></svg>
      </button>
    {/if}
  </header>

  <div class="col-start-1 row-[1/-1] min-h-0 min-w-0 overflow-clip">
    <aside id="projects" class="box-border grid h-full min-h-0 w-[max(100%,var(--projects-width))] min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] border-e border-divider bg-surface"
      aria-label="Projects" inert={projectsCollapsed}>
      <header class="box-border flex min-h-(--toolbar-height) items-center justify-between gap-[0.45rem] border-be border-divider px-[0.85rem] py-[0.55rem] font-bold">
        <span>Projects</span>
        <button class="control workspace-button p-[0.23rem] enabled:hover:bg-toolbar" type="button" aria-label="Add checkout" title="Add checkout"
          onclick={addProject} disabled={busy}>
          <svg class="toolbar-icon" aria-hidden="true" viewBox="0 0 16 16" fill="none"><path d="M8 3v10M3 8h10" /></svg>
        </button>
      </header>
      <div class="project-list overflow-auto px-[0.65rem] py-[0.35rem]">
        {#each projects as project (project.id)}
          <button class="control workspace-button not-first:mt-[0.2rem] block w-full border-transparent bg-transparent text-start
            enabled:hover:bg-toolbar aria-current:border-accent aria-current:bg-selection aria-current:text-accent"
            type="button" title={project.mainCheckout ?? project.name} aria-current={activeProjectId === project.id ? "true" : undefined}
            onclick={() => openProject(project)} disabled={busy || !project.worktrees.length}>
            <strong class="block truncate">{project.name}</strong>
            {#if project.mainCheckout}
              <small class="block truncate text-[0.85rem] text-muted">{checkoutLabel(project.mainCheckout)}</small>
            {/if}
          </button>
          {#if project.worktreeError}
            <p class="m-0 px-[0.52rem] text-[0.85rem] wrap-anywhere text-muted">{project.worktreeError}</p>
          {/if}
        {/each}
      </div>
      <footer class="relative z-2 flex items-center justify-between gap-[0.45rem] border-bs border-divider px-[0.85rem] py-[0.55rem]">
        <h1 class="m-0 flex items-center gap-[0.45rem] text-[1rem]"><svg class="size-5 stroke-accent stroke-[1.4]" aria-hidden="true" viewBox="0 0 18 18" fill="none"><rect x="1.5" y="1.5" width="15" height="15" rx="3" /><path d="M6 7h6M9 4v6m-3 3h6" /></svg>Diffest</h1>
        <button class={[
          "control workspace-button relative p-[0.23rem] enabled:hover:bg-selection",
          settingsAnnouncement && "after:absolute after:top-[0.12rem] after:right-[0.12rem] after:size-[0.35rem] after:rounded-full after:bg-removed-ink after:content-['']",
        ]}
          type="button" bind:this={settingsButton} title="Settings"
          aria-label={settingsAnnouncement ? "Settings, error" : "Settings"} onclick={openSettings}>
          <svg class="toolbar-icon" aria-hidden="true" viewBox="0 0 16 16" fill="none">
            <path d="m6.8 1.8-.4 1.4-1.1.6-1.4-.4-1.2 2 .9 1.2v1.3l-.9 1.2 1.2 2 1.4-.4 1.1.6.4 1.4h2.4l.4-1.4 1.1-.6 1.4.4 1.2-2-.9-1.2V6.6l.9-1.2-1.2-2-1.4.4-1.1-.6-.4-1.4Z" transform="translate(0 .75)" />
            <circle cx="8" cy="8" r="2" />
          </svg>
        </button>
      </footer>
    </aside>
  </div>
  {#if !projectsCollapsed}
    <SidebarResizer side="left" controls="projects" label="Projects sidebar width" width={projectsWidth}
      minWidth={projectsMinWidth} maxWidth={projectsMaxWidth} defaultWidth={projectsDefaultWidth}
      onresize={width => { preferredProjectsWidth = width; }} />
  {/if}

  <section class={[
    "relative col-start-2 row-start-2 flex min-h-0 min-w-0 flex-col",
    !files.length && "overflow-auto",
  ]} aria-label="Review workspace" aria-busy={busy}>
    <span class="sr-only" aria-live="polite">{settingsAnnouncement}</span>
    {#if error}
      <p class="m-0 bg-removed px-[0.85rem] py-[0.55rem] wrap-anywhere text-removed-ink" role="alert">{error}</p>
    {/if}
    {#if revisions}
      <div class={[
        "grid min-h-0 min-w-0 flex-1 transition-[grid-template-columns] duration-260 ease-sidebar motion-reduce:transition-none",
        "has-[[data-resizing]]:transition-none",
        filesCollapsed ? "grid-cols-[minmax(0,1fr)_0px]" : "grid-cols-[minmax(0,1fr)_var(--files-width)]",
      ]} style:--files-width={`${ filesWidth }px`}>
        {#if files.length}
          {#key reviewSession}
            <ReviewStream {files} order={orderedIndices} {categories} {reviewedFiles} worktree={worktreeReview} {comparison} checkout={activeCheckout}
              {layout} patches={patchSummaries} busy={busy || comparisonUpdate === "branch_deleted"}
              onactivefile={index => { activeFileIndex = index; }}
              onreview={toggleFileReviewed} onstage={stageWorktreePatch} bind:this={reviewStream} />
          {/key}
        {:else}
          <div class="min-w-0 overflow-auto p-5">
            {#if busy}
              <p class="m-0 text-muted">Loading review…</p>
            {:else if openReviewState}
              <h2 class="m-0 text-[1.1rem]">{worktreeReview ? "No uncommitted changes." : "No differences."}</h2>
            {:else if !error}
              <h2 class="m-0 text-[1.1rem]">{reviewTab === "range" ? "Choose branches to compare." : "No commits yet."}</h2>
            {/if}
          </div>
        {/if}
        <div class="col-start-2 row-start-1 flex min-h-0 min-w-0 justify-end overflow-clip">
          <aside id="changed-files" class="box-border w-[max(100%,var(--files-width))] flex-none overflow-auto border-s border-divider bg-surface" aria-label="File sidebar" inert={filesCollapsed}>
            <ReviewSelector tab={reviewTab} {revisions} {range} commit={selectedCommit} patches={worktreeReview}
              {busy} {fetchStatus} onselect={selectReviewTab} oncompare={compare} oncommit={chooseCommit} onfetch={fetchBranches} />
            <header class="sticky top-0 z-1 bg-surface px-[0.8rem] pt-[0.7rem] pb-[0.4rem]">
              <div class="flex items-center gap-[0.4rem]">
                <strong>Files <span class="font-normal text-muted">{files.length}</span></strong>
                {#if lineTotals.added || lineTotals.removed}
                  <span class="ms-auto flex gap-[0.3rem] font-mono text-[0.75rem]/[normal] compact:gap-[0.16rem]" role="group"
                    aria-label={`Total lines added ${ lineTotals.added }, lines removed ${ lineTotals.removed }`}>
                    {#if lineTotals.added}<span class="text-added-ink" aria-hidden="true">+{lineTotals.added}</span>{/if}
                    {#if lineTotals.removed}<span class="text-removed-ink" aria-hidden="true">−{lineTotals.removed}</span>{/if}
                  </span>
                {/if}
              </div>
              {#if files.length || review}
                <p id="review-progress" class="m-0 text-[0.8rem] text-muted" role="status">{reviewStatus(files.length, reviewedFileCount)}</p>
              {/if}
              {#if files.length}
                <progress class="mbs-[0.4rem] mbe-[0.2rem] block h-[0.2rem] w-full appearance-none overflow-hidden rounded-xs border-0 bg-divider
                  [&::-webkit-progress-bar]:bg-divider [&::-webkit-progress-value]:bg-accent [&::-moz-progress-bar]:bg-accent"
                  aria-label="Review progress" value={reviewedFileCount} max={files.length}></progress>
              {/if}
            </header>
            <CategorizedFileTree {groups} {patchSummaries}>
              {#snippet entry(index)}
                {@const file = files[index]}
                {@const worktreePatch = worktreeReview?.[index]}
                {@const checked = worktreePatch?.reviewed ?? reviewedFiles.has(index)}
                {@const counts = patchSummaries[index]}
                <button class="control workspace-button relative flex min-h-8 w-full items-center gap-[0.36rem] border-transparent bg-transparent text-start
                  enabled:hover:bg-toolbar aria-pressed:border-accent aria-pressed:bg-selection aria-pressed:text-accent compact:gap-[0.24rem] compact:px-[0.22rem]"
                  type="button" aria-pressed={selectedIndex === index}
                  title={file.previousPath ? `${ file.previousPath } → ${ file.path }` : file.path}
                  aria-controls={`file-review-${ index }`} onclick={() => jumpToFile(index)}>
                  <span class={["w-[1em] flex-none font-mono text-[0.76rem]/[normal]", file.status === "U" ? "text-removed-ink" : "text-muted"]}
                    aria-hidden="true">{file.status}</span>
                  <span class="sr-only">{statusLabels[file.status] ?? file.status}</span>
                  <span class="min-w-0 flex-1">
                    <strong class="block truncate text-[0.9rem] font-[550]">{fileName(file.path)}</strong>
                    {#if worktreePatch || file.previousPath || file.path.includes("/")}
                      <small class="block truncate text-[0.75rem] text-muted">
                        {#if worktreePatch}{worktreePatch.side === "staged" ? "Staged" : "Unstaged"}{/if}
                        {#if worktreePatch && (file.previousPath || file.path.includes("/"))}<span aria-hidden="true"> · </span>{/if}
                        {#if file.previousPath}{file.previousPath} → {:else}{file.path.slice(0, file.path.lastIndexOf("/") + 1)}{/if}
                      </small>
                    {/if}
                  </span>
                  <span class="ms-auto flex gap-[0.3rem] font-mono text-[0.75rem]/[normal] compact:gap-[0.16rem]">
                    {#if counts.added}<span class="text-added-ink">+{counts.added}</span>{/if}
                    {#if counts.removed}<span class="text-removed-ink">−{counts.removed}</span>{/if}
                  </span>
                  {#if worktreePatch || comparison}
                    <span class={["flex-none", checked ? "text-accent" : "text-muted"]}>
                      <span class="sr-only">{checked ? "Reviewed" : "Unreviewed"}</span>
                      <svg class="toolbar-icon" aria-hidden="true" viewBox="0 0 16 16" fill="none">
                        {#if checked}<path d="m3 8 3 3 7-7" />{:else}<circle cx="8" cy="8" r="4" />{/if}
                      </svg>
                    </span>
                  {/if}
                </button>
              {/snippet}
            </CategorizedFileTree>
          </aside>
        </div>
        {#if !filesCollapsed}
          <SidebarResizer side="right" controls="changed-files" label="Files sidebar width" width={filesWidth}
            minWidth={filesMinWidth} maxWidth={filesMaxWidth} defaultWidth={filesDefaultWidth}
            onresize={width => { preferredFilesWidth = width; }} />
        {/if}
      </div>
    {:else}
      <div class="p-5">
        <h2 class="m-0 mbe-[0.35rem] text-[1.1rem]">Open a local checkout</h2>
        <p class="m-0 text-muted">Add a checkout or select a project.</p>
      </div>
    {/if}
  </section>
</main>
{#if settingsOpen}
  <CategorySettings {projects} {drafts} onback={closeSettings} onsaved={refreshReviewSettings} />
{/if}
