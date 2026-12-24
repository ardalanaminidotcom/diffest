<script lang="ts">
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import check from "@iconify-icons/lucide/check";
import downloadIcon from "@iconify-icons/lucide/download";
import folderOpen from "@iconify-icons/lucide/folder-open";
import gitBranch from "@iconify-icons/lucide/git-branch";
import gitCommitHorizontal from "@iconify-icons/lucide/git-commit-horizontal";
import panelLeft from "@iconify-icons/lucide/panel-left";
import panelRight from "@iconify-icons/lucide/panel-right";
import plus from "@iconify-icons/lucide/plus";
import rotateCw from "@iconify-icons/lucide/rotate-cw";
import settingsIcon from "@iconify-icons/lucide/settings";
import x from "@iconify-icons/lucide/x";
import githubIcon from "@iconify-icons/thesvg/github";
import { getBuiltInSpriteSheet } from "@pierre/trees";
import { Channel, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type Update, check as checkUpdate } from "@tauri-apps/plugin-updater";
import { onMount, tick, untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import AboutSettings from "../lib/about-settings.svelte";
import { type AppUpdate, updateStatus } from "../lib/app-update.js";
import {
  type Categorization,
  type CategoryRuleDraft,
  type FileCategory,
  type FileSidebarLayout,
  groupFiles,
} from "../lib/category-settings.js";
import CategorySettings from "../lib/category-settings.svelte";
import { type FileDetails, fileDetailsSource, fileSizeChange } from "../lib/file-details.js";
import { reviewFileOrder, samePaths } from "../lib/file-hierarchy.js";
import GitActions, { type GitAction } from "../lib/git-actions.svelte";
import { GitHubConnection } from "../lib/github-connection.svelte.js";
import {
  removeOtherAccountSnapshots, removeProjectSnapshots, saveCheckoutPulls,
  savePullLayout, savedCheckoutPulls, savedPullLayout,
} from "../lib/github-review-session.js";
import GitHubReview, { type PullRefreshStatus } from "../lib/github-review.svelte";
import {
  type GitHubAccount, type GitHubProject, type GitHubPullCatalog, type GitHubRepository,
  githubError, githubPublicRepositoryMissing,
  githubRepositoryAccessDenied, githubSessionExpired,
} from "../lib/github.js";
import { parseReviewPatch } from "../lib/patch.js";
import ProjectAddDialog from "../lib/project-add-dialog.svelte";
import { type GitFetchSettings, ProjectFetches, fetchInterval, scheduleProjectFetch } from "../lib/project-fetch.js";
import ProjectList from "../lib/project-list.svelte";
import ProjectSearch from "../lib/project-search.svelte";
import PullRepositoryPicker from "../lib/pull-repository-picker.svelte";
import RepositoryLink, { repositoryLinkError } from "../lib/repository-link.svelte";
import ReviewFiles from "../lib/review-files.svelte";
import ReviewSelector from "../lib/review-selector.svelte";
import { type ReviewSession, ReviewSessions, availableReviewRange } from "../lib/review-session.js";
import ReviewStream from "../lib/review-stream.svelte";
import ReviewTabs, { type ReviewMode } from "../lib/review-tabs.svelte";
import { getReviewWorkerPool } from "../lib/review-worker-pool.js";
import {
  type ChangedFile,
  type CommitHistoryPage,
  type CommitHistoryWindow,
  type CommitReviewProgress,
  type Comparison,
  type ComparisonSession,
  type ComparisonUpdate,
  type DiffLayout,
  type GitHubRemote,
  type Project,
  type Registration,
  type ReviewSelection,
  type ReviewTab,
  type Revisions,
  type StageWorktreePatchResult,
  type WorktreePatch,
  canOpenProject,
  isGitHubOnlyProject,
} from "../lib/revisions.js";
import SidebarResizer from "../lib/sidebar-resizer.svelte";
import { Sidebar } from "../lib/sidebar.svelte.js";
import { type Theme, watchTheme } from "../lib/theme.js";
import Button from "../lib/ui/button.svelte";
import DiffLayoutControl from "../lib/ui/diff-layout-control.svelte";
import Picker from "../lib/ui/picker.svelte";
import WindowTitleBar from "../lib/window-title-bar.svelte";
import WorkspaceBrand from "../lib/workspace-brand.svelte";
import WorkspaceSidebar from "../lib/workspace-sidebar.svelte";
import WorktreePicker from "../lib/worktree-picker.svelte";

const addProjectOptions = [
  {
    value : "local",
    label : "Add a local project",
    detail: "Open an existing Git checkout",
    icon  : folderOpen,
  },
  {
    value : "github",
    label : "Add a GitHub repository",
    detail: "Review pull requests without cloning",
    icon  : githubIcon,
  },
  {
    value : "clone",
    label : "Clone a Git repository",
    detail: "Create a local copy from a Git URL",
    icon  : downloadIcon,
  },
];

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

interface RemovedProject {
  project: Project;
  pinnedIndex: number;
  wasActive: boolean;
}

interface ProjectVisibility {
  projectId: number;
  removed: boolean;
}

interface ParsedFile {
  file: ChangedFile;
  patch: ReturnType<typeof parseReviewPatch>;
}

interface ReviewPosition {
  index: number;
  offset: number;
  collapsed: boolean | null;
}
/* eslint-enable @stylistic/key-spacing */

let projects = $state<Project[]>([]);
let pinnedProjectIds = $state<number[]>([]);
let projectAnnouncement = $state("");
let projectUndo = $state.raw<RemovedProject | null>(null);
let projectList = $state<ReturnType<typeof ProjectList>>();
let undoProjectButton = $state<HTMLButtonElement>();
let checkoutHomePrefix = $state<string | null>(null);
let activeCheckout = $state("");
let activeProjectId = $state<number | null>(null);
let githubProject = $state.raw<GitHubProject | null>(null);
let checkoutPullReview = $state.raw<GitHubProject | null>(null);
let choosingPullRepository = $state.raw<Project | null>(null);
let pullReview = $state<ReturnType<typeof GitHubReview>>();
let pullRefreshStatus = $state<PullRefreshStatus>(null);
const mountedGitHubProject = $derived(githubProject ?? checkoutPullReview);
const selectedProjectId = $derived(githubProject?.projectId ?? activeProjectId);
const viewingCheckoutPulls = $derived(githubProject !== null && githubProject.projectId === activeProjectId);
let includePrivateRepositories = $state(false);
const pullCatalogs = new Map<string, GitHubPullCatalog>();
const githubConnection = new GitHubConnection(() => {
  pullCatalogs.clear();
  removeOtherAccountSnapshots(githubConnection.account?.id ?? null);
  const account = githubConnection.account;
  const canKeep = (project: GitHubProject | null): boolean => {
    if (project?.repository.public) return true;
    return Boolean(project?.account && !project.account.privateRepositories && account?.privateRepositories
      && account.id === project.account.id);
  };
  if (!canKeep(githubProject)) githubProject = null;
  if (!canKeep(checkoutPullReview)) checkoutPullReview = null;
  const undoProject = projectUndo?.project;
  if (undoProject && isGitHubOnlyProject(undoProject) && undoProject.githubRepository.accountId) {
    projectUndo = null;
    projectAnnouncement = "";
  }
});

const checkoutProjects = $derived(projects.filter(project => !isGitHubOnlyProject(project)));

function githubRemotes(project: Project): GitHubRemote[] {
  if (project.githubRemotes?.length) return project.githubRemotes;
  if (!project.githubRepository) return [];
  return [
    {
      name    : "origin",
      fullName: project.githubRepository.fullName,
    },
  ];
}

function pullRepositories(project: Project): GitHubRemote[] {
  const seen = new Set<string>();
  return githubRemotes(project).filter((remote) => {
    const name = remote.fullName.toLowerCase();
    if (seen.has(name)) return false;

    seen.add(name);
    return true;
  });
}

function checkoutForRepository(fullName: string): Project | undefined {
  const name = fullName.toLowerCase();
  const checkouts = checkoutProjects.filter(project => project.worktrees.length > 0
    && githubRemotes(project).some(remote => remote.fullName.toLowerCase() === name));
  return checkouts.find(project => project.id === activeProjectId) ?? checkouts[0];
}

function projectIsVisible(project: Project): boolean {
  if (!isGitHubOnlyProject(project)) return true;
  const { accountId, id, fullName } = project.githubRepository;
  if (checkoutForRepository(fullName)) return false;
  if (!accountId) return true;
  return accountId === githubConnection.account?.id
    && !projects.some(candidate => isGitHubOnlyProject(candidate) && !candidate.githubRepository.accountId
      && candidate.githubRepository.id === id);
}

function projectForRepository(repository: GitHubRepository): Project | undefined {
  return checkoutForRepository(repository.fullName)
    ?? projects.find(project => isGitHubOnlyProject(project) && project.githubRepository.id === repository.id
      && projectIsVisible(project));
}

const visibleProjects = $derived(projects.filter(projectIsVisible));
const reviewSessions = new ReviewSessions();
let reviewRestoreIncomplete = $state(false);
let restoredRangeAfterFetch = $state.raw<ReviewSelection | null>(null);
const unavailableRangeMessage = "A saved comparison branch is unavailable. Choose a branch to continue.";
let revisions = $state<Revisions | null>(null);
let worktreeWatch: Promise<void> | undefined;
let headRefreshRequests = $state(0);
let refreshingHead = $state(false);
const headRefreshDelay = 100;
let reviewTab = $state<ReviewTab>("worktree");
let selectedCommit = $state("");
let commitHistory = $state.raw<CommitHistoryWindow | null>(null);
let historyVersion = $state(0);
let range = $state<ReviewSelection>({
  base  : "",
  target: "HEAD",
  mode  : "between",
});
const checkoutBranches = $derived([
  {
    label  : "Local branches",
    choices: (revisions?.branches ?? []).map(branch => ({
      value: `refs/heads/${ branch }`,
      label: branch,
    })),
  },
  {
    label  : "Remote branches",
    choices: [...revisions?.remoteBranches ?? [], ...revisions?.syncedRemoteBranches ?? []].toSorted().map(branch => ({
      value: `refs/remotes/${ branch }`,
      label: branch,
    })),
  },
].filter(group => group.choices.length > 0));
const branchLabel = $derived(revisions?.currentBranch?.replace(/^refs\/heads\//u, "")
  ?? revisions?.headCommit?.slice(0, 7) ?? "Detached HEAD");
let gitActionStatus = $state("");
let gitActionFailed = $state(false);
let failedLinkProject = $state<number | null>(null);
const notification = $derived(failedLinkProject === null ? gitActionStatus : repositoryLinkError);
const notificationFailed = $derived(failedLinkProject !== null || gitActionFailed);
let syncing = $state(false);
let backgroundFetchError = $state("");
let fetchScheduleStart = $state(0);
let gitFetchSettings = $state.raw<GitFetchSettings>();
let gitFetchSettingsError = $state("");
const fetches = new ProjectFetches(async (checkout, background) => {
  const parameters = {
    checkout,
    ...background && { background },
  };
  return {
    checkout,
    revisions: await invoke<Revisions>("fetch_revisions", parameters),
  };
});
const projectFetchSeconds = $derived.by(() => {
  if (typeof activeProjectId !== "number") return 0;
  return fetchInterval(gitFetchSettings, activeProjectId);
});

$effect(() => {
  if (failedLinkProject !== selectedProjectId || syncing) failedLinkProject = null;
});

$effect(() => {
  if (!gitActionStatus || gitActionFailed) return;

  const notificationDuration = 4000;
  const timeout = globalThis.setTimeout(() => {
    gitActionStatus = "";
  }, notificationDuration);
  return () => globalThis.clearTimeout(timeout);
});
let openReviewState = $state<OpenReview | null>(null);
let comparison = $derived(openReviewState?.kind === "comparison" ? openReviewState.comparison : null);
let review = $derived(openReviewState?.kind === "comparison" ? openReviewState.progress : null);
let worktreeReview = $derived(openReviewState?.kind === "worktree" ? openReviewState.patches : null);
let reviewedFiles = $derived(new Set(review?.reviewedFiles));
const viewedIndices = $derived.by(() => {
  if (!worktreeReview) return reviewedFiles;

  const indices = new Set<number>();
  for (const [index, patch] of worktreeReview.entries()) {
    if (!patch.reviewed) continue;

    indices.add(index);
  }
  return indices;
});
let fileSidebarLayout = $state<FileSidebarLayout>("hierarchy");
let defaultLayout = $state<DiffLayout>("unified");
let layoutOverride = $state<DiffLayout | null>(null);
let layout = $derived(layoutOverride ?? defaultLayout);
let pullLayoutOverride = $state<DiffLayout | null>(null);
const pullLayout = $derived(pullLayoutOverride ?? defaultLayout);
let activeFileIndex = $state<number | null>(null);
let reviewSession = $state(0);
let discovered = $state.raw<ChangedFile[] | null>(null);
let pendingFile = $state<number | null>(null);
let files = $derived(discovered ?? worktreeReview ?? comparison?.files ?? []);
let mainCheckout = $derived(projects.find(project => project.id === activeProjectId)?.mainCheckout ?? null);
let paths = $derived(files.map(file => file.path));
let categorizedFiles = $state.raw<CategorizedFiles>();
const categories = $derived(categorizedFiles?.checkout === mainCheckout && samePaths(categorizedFiles.paths, paths)
  ? categorizedFiles.categories
  : null);
const groups = $derived(groupFiles(paths, categories ?? []));
const orderedIndices = $derived(reviewFileOrder(paths, groups, fileSidebarLayout));
const selectedIndex = $derived((discovered ? pendingFile : activeFileIndex) ?? orderedIndices[0] ?? 0);
const selectedWorktreePatch = $derived(worktreeReview?.[selectedIndex]);
let error = $state("");
let busy = $state(false);

let pendingUpdate = $state<Update | null>(null);
let updatePhase = $state<AppUpdate["phase"]>("unavailable");
let updateError = $state("");
let updatePercent = $state<number | null>(null);
const appUpdate: AppUpdate = $derived({
  phase  : updatePhase,
  version: pendingUpdate?.version,
  percent: updatePercent,
  error  : updateError,
});
const updateInfo = $derived(updateStatus(appUpdate));
const updateAction = $derived(updateInfo.footerAction);
let comparisonUpdate = $state<ComparisonUpdate>("current");
let localReviewUpdate = $state(false);
const canRefreshReview = $derived(comparisonUpdate === "available" || localReviewUpdate);
const comparisonUpdateInterval = 5000;
const localReviewUpdateInterval = 30_000;
let checkingUpdate = $state(false);
let checkingLocalUpdate = $state(false);
const installPending = $derived(updatePhase === "ready" || updatePhase === "restart");
const installBlocked = $derived(installPending && (busy || checkingUpdate || checkingLocalUpdate));
const updateDisabled = $derived(updatePhase === "unavailable" || updateInfo.working || installBlocked);
let refreshingReview = $state(false);
const projectSidebar = new Sidebar("projects");
const fileSidebar = new Sidebar("changed-files");
const projectsDefaultWidth = 234;
const projectsMinWidth = 160;
const projectsWidthLimit = 360;
const projectsWindowShare = 0.3;
const filesDefaultWidth = 300;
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
let settingsDialog = $state.raw<{ section: "general" | "github"; } | null>(null);
let addProjectDialog = $state<"github" | "clone" | null>(null);
let addProjectButton = $state<HTMLButtonElement>();
let theme = $state<Theme>("system");
let settingsFileIndex: number | null = null;
const drafts: Record<string, CategoryRuleDraft | null> = {};
let settingsAnnouncement = $state("");
let settingsButton: HTMLButtonElement | undefined = $state();
let pendingSettingsRead = 0;
let categorizedCheckout: string | null | undefined;
let categorizedPaths: string[] = [];
let reviewStream: ReturnType<typeof ReviewStream> | undefined = $state();
let positionToRestore = $state.raw<ReviewPosition | null>(null);
let positionSaveTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
const positionSaveInterval = 250;

function reviewFileKey(file: ChangedFile, index: number): string {
  return JSON.stringify([file.path, file.pathBytes ?? null, worktreeReview?.[index]?.side ?? null]);
}

function saveActiveReview(): void {
  const remoteOnly = githubProject && !viewingCheckoutPulls;
  if (remoteOnly || busy || activeProjectId === null || !activeCheckout
    || positionToRestore || reviewRestoreIncomplete) return;

  const index = selectedIndex;
  const file = files[index];
  const position = reviewStream?.filePosition(index);
  reviewSessions.save(activeProjectId, {
    checkout : activeCheckout,
    tab      : reviewTab,
    commit   : selectedCommit,
    range,
    layout   : layoutOverride,
    file     : file ? reviewFileKey(file, index) : null,
    offset   : position?.offset ?? 0,
    collapsed: position?.collapsed ?? null,
  });
}

$effect(saveActiveReview);

function saveReviewPosition(): void {
  if (positionSaveTimer !== null) return;

  positionSaveTimer = globalThis.setTimeout(() => {
    positionSaveTimer = null;
    saveActiveReview();
  }, positionSaveInterval);
}

$effect(() => {
  const stream = reviewStream;
  const position = positionToRestore;
  if (!stream || !position || categories === null) return;

  // Wait for CodeView to lay out the categorized files before restoring its scroll position.
  void tick().then(async () => {
    if (positionToRestore !== position || reviewStream !== stream) return;

    await stream.restorePosition(position.index, position.offset, position.collapsed);
    if (positionToRestore === position) positionToRestore = null;
  });
});
const activeProject = $derived(projects.find(project => project.id === activeProjectId));
let patchCache: ParsedFile[] = [];
const patchSummaries = $derived.by(() => {
  if (discovered) return [];
  patchCache = files.map((file, index) => {
    const previous = patchCache.at(index);
    if (previous?.file.patch === file.patch && previous.file.pages?.key === file.pages?.key
      && previous.file.path === file.path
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
let sizeChanges = $state.raw(new SvelteMap<number | string, number | null>());

function sizeChange(index: number): number | null {
  return sizeChanges.get(worktreeReview?.[index]?.fingerprint ?? index) ?? null;
}

$effect(() => {
  const checkout = activeCheckout;
  const changes = sizeChanges;
  if (discovered) return;
  const requests = files.flatMap((file, index) => {
    if (!patchSummaries[index].binary) return [];
    const fingerprint = worktreeReview?.[index]?.fingerprint;
    const source = fileDetailsSource(file, {
      comparison,
      fingerprint,
    });
    return source
      ? [
          {
            key: fingerprint ?? index,
            source,
          },
        ]
      : [];
  });
  let current = true;

  // Leave preview payloads to the expanded files in the virtualized diff.
  void untrack(async () => {
    for (const { key, source } of requests) {
      if (!current) return;
      if (changes.has(key)) continue;
      // eslint-disable-next-line no-await-in-loop -- Keep background Git requests sequential.
      const details = await invoke<FileDetails>("read_file_details", {
        checkout,
        source,
        includePreview: false,
      }).catch(() => null);
      if (current && details) changes.set(key, fileSizeChange(details));
    }
  });
  return () => {
    current = false;
  };
});

const reviewedWorktreeCount = $derived(worktreeReview?.filter(patch => patch.reviewed).length);
const reviewedFileCount = $derived(reviewedWorktreeCount ?? review?.summary.reviewedCount ?? 0);

const shortcuts = [
  ["Toggle projects", "["],
  ["Toggle files", "]"],
  ["Previous file", "K"],
  ["Next file", "J"],
  ["Toggle reviewed", "V"],
  ["Settings", ","],
  ["Keyboard shortcuts", "?"],
  ["Close panel", "Esc"],
];
let shortcutDialog = $state<HTMLDialogElement>();
let showShortcuts = $state(false);

$effect(() => {
  if (showShortcuts) shortcutDialog?.showModal();
});

const compactWidth = 1000;
const narrowWidth = 740;

$effect(() => {
  projectSidebar.compact = windowWidth > 0 && windowWidth < compactWidth;
  fileSidebar.compact = windowWidth > 0 && windowWidth < narrowWidth;
  projectSidebar.dismiss();
  fileSidebar.dismiss();
});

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
    fileSidebarLayout = settings.fileSidebarLayout ?? "hierarchy";
    theme = settings.theme ?? "system";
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

let pullCategoryVersion = $state(0);
function refreshReviewSettings(): Promise<void> {
  pullCategoryVersion++;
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

async function loadGitFetchSettings(): Promise<void> {
  try {
    gitFetchSettings = await invoke<GitFetchSettings>("read_git_fetch_settings");
    gitFetchSettingsError = "";
  } catch (error_) {
    gitFetchSettingsError = String(error_);
  }
}

function openSettings(section: "general" | "github" = "general"): void {
  if (!gitFetchSettings && gitFetchSettingsError) void loadGitFetchSettings();
  settingsFileIndex = files.length > 0 ? selectedIndex : null;
  settingsDialog = { section };
  projectSidebar.dismiss();
  fileSidebar.dismiss();
  settingsOpen = true;
}

function shortcut(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing || event.altKey
    || settingsOpen || addProjectDialog || showShortcuts) return;
  if ((event.ctrlKey || event.metaKey) && event.key !== ",") return;
  const input = "input,textarea,select,dialog,[contenteditable],[role=menu],[role=listbox],[role=dialog],.ui-picker";
  if (event.composedPath().some(node => node instanceof globalThis.Element && node.matches(input))) return;

  const { key } = event;
  if (event.repeat && key !== "j" && key !== "k") return;
  if (key === "[") {
    projectSidebar.toggle();
  } else if (key === "]" && (revisions || githubProject)) {
    fileSidebar.toggle();
  } else if (key === "?") {
    showShortcuts = true;
  } else if (key === "," && !settingsButton?.disabled) {
    openSettings();
  } else if (!busy && (key === "j" || key === "k" || key === "v")) {
    if (githubProject) pullReview?.fileShortcut(key);
    else reviewStream?.fileShortcut(key, selectedIndex);
  } else {
    return;
  }
  event.preventDefault();
}

async function saveGitFetchInterval(projectId: number | null, seconds: number | null, version: string): Promise<void> {
  gitFetchSettings = await invoke<GitFetchSettings>("save_git_fetch_interval", {
    projectId,
    seconds,
    version,
  });
}

async function closeSettings(): Promise<void> {
  settingsOpen = false;
  await tick();
  const selected = settingsFileIndex;
  if (selected !== null && selected < files.length && selectedIndex !== selected) activeFileIndex = selected;

  settingsFileIndex = null;
  (projectSidebar.docked ? settingsButton : projectSidebar.button)?.focus({ preventScroll: true });
}

$effect(() => watchTheme(theme));

function startFileStream(): void {
  positionToRestore = null;
  activeFileIndex = null;
  sizeChanges = new SvelteMap();
  reviewSession++;
}

function jumpToFile(index: number): void {
  fileSidebar.dismiss();
  if (discovered) {
    pendingFile = index;
    return;
  }
  positionToRestore = null;
  activeFileIndex = index;
  reviewStream?.jumpTo(index);
}

async function run(action: () => Promise<void>): Promise<void> {
  if (busy) return;

  saveActiveReview();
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

async function checkForAppUpdate(manual: boolean): Promise<void> {
  const retrying = updatePhase === "retry";
  updatePhase = "checking";
  updateError = "";
  try {
    pendingUpdate = await checkUpdate({ timeout: 10_000 });
    updatePhase = pendingUpdate ? "available" : manual ? "current" : "idle";
  } catch {
    updatePhase = retrying ? "retry" : "idle";
    if (manual) updateError = "Could not check for updates. Try again.";
  }
}

async function applyAppUpdate(): Promise<void> {
  if (updateDisabled) return;

  if (updatePhase === "idle" || updatePhase === "current" || updatePhase === "retry") {
    await checkForAppUpdate(true);
    return;
  }

  const update = pendingUpdate;
  if (!update) return;

  updateError = "";
  if (updatePhase === "available") {
    updatePhase = "downloading";
    updatePercent = null;
    const fullPercent = 100;
    let total: number | undefined;
    let received = 0;
    try {
      await update.download((event) => {
        if (event.event === "Started") total = event.data.contentLength;
        if (event.event === "Progress") {
          received += event.data.chunkLength;
          if (total) updatePercent = Math.min(fullPercent, Math.floor(received * fullPercent / total));
        }
      });
      updatePhase = "ready";
    } catch {
      updatePhase = "available";
      updateError = "Could not download the update. Try again.";
    }
  } else if (installPending) {
    await run(async () => {
      try {
        if (updatePhase === "ready") {
          updatePhase = "installing";
          await update.install();
          updatePhase = "restart";
        }
        await invoke("restart_after_update");
      } catch {
        if (updatePhase === "installing") {
          // On Windows Tauri may have hidden the window and cleared update resources before the installer failed.
          await invoke("show_after_failed_update").catch(() => null);
          await update.close().catch(() => null);
          pendingUpdate = null;
          updatePhase = "retry";
          updateError = "Could not install the update. Check again to retry.";
        } else {
          updateError = "Could not restart Diffest. Try again.";
        }
      }
    });
  }
}

async function checkComparisonUpdate(): Promise<void> {
  const current = openReviewState;
  const session = reviewSession;
  if (checkingUpdate || updatePhase === "installing" || updatePhase === "restart"
    || current?.kind !== "comparison" || comparisonUpdate === "branch_deleted") return;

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

async function checkLocalReviewUpdate(): Promise<void> {
  const checkout = activeCheckout;
  const tab = reviewTab;
  const current = openReviewState;
  const history = tab === "commit" ? commitHistory : null;
  const previous = tab === "range" && current === null ? revisions ?? null : null;
  if (!revisions || busy || checkingLocalUpdate) return;
  if (tab !== "worktree" && !history && !previous) return;

  checkingLocalUpdate = true;
  try {
    // The worktree check compares patch fingerprints without changing review marks.
    let available: boolean;
    if (tab === "worktree") {
      const changed = await invoke<boolean>("worktree_update", {
        checkout,
        fingerprints: current?.kind === "worktree" ? current.patches.map(patch => patch.fingerprint) : [],
      });
      available = changed || current === null;
    } else {
      const next = await invoke<Revisions>("open_worktree", { checkout });
      if (previous && previous !== revisions) return;
      available = previous
        ? next.currentBranch !== previous.currentBranch || next.headCommit !== previous.headCommit
        || !samePaths(next.branches, previous.branches) || !samePaths(next.remoteBranches, previous.remoteBranches)
        || !samePaths(next.syncedRemoteBranches ?? [], previous.syncedRemoteBranches ?? [])
        : (next.headCommit ?? null) !== history?.tip;
    }
    if (busy || checkout !== activeCheckout || current !== openReviewState || tab !== reviewTab) return;
    if (history && history.tip !== commitHistory?.tip) return;
    localReviewUpdate = available;
  } catch {
    // Keep the last known state when Git is temporarily unavailable.
  } finally {
    checkingLocalUpdate = false;
  }
}

function checkoutLabel(path: string): string {
  if (!checkoutHomePrefix) return path;
  if (path === checkoutHomePrefix.slice(0, -1) || path === checkoutHomePrefix) return "~";
  return path.startsWith(checkoutHomePrefix) ? `~${ path.slice(checkoutHomePrefix.length - 1) }` : path;
}

function applyCheckoutRevisions(checkout: string, next: Revisions): void {
  revisions = next;
  const worktree = activeProject?.worktrees.find(item => item.path === checkout);
  if (worktree) worktree.branch = next.currentBranch?.replace(/^refs\/heads\//u, "") ?? null;
}

async function refreshWorktreeHead(checkout: string): Promise<void> {
  const previous = revisions;
  if (busy || checkout !== activeCheckout || !previous) return;

  headRefreshRequests = 0;
  refreshingHead = true;
  try {
    const next = await invoke<Revisions | null>("refresh_worktree_head", {
      checkout,
      currentBranch: previous.currentBranch,
      headCommit   : previous.headCommit ?? null,
    });
    if (checkout !== activeCheckout) return;
    if (busy || revisions !== previous) headRefreshRequests++;
    else if (next) applyCheckoutRevisions(checkout, next);
  } catch {
    // Keep the last known HEAD when a local checkout is temporarily unavailable.
  } finally {
    refreshingHead = false;
  }
}

$effect(() => {
  const checkout = activeCheckout;
  if (!checkout && !worktreeWatch) return;

  let current = true;
  function requestRefresh(): void {
    if (current && checkout && checkout === activeCheckout) headRefreshRequests++;
  }

  // Serialize watcher changes so a slower setup cannot replace a newer worktree's watcher.
  worktreeWatch = (worktreeWatch ?? Promise.resolve()).then(async () => {
    if (!current) return;
    await invoke("watch_worktree", {
      checkout: checkout || null,
      onChange: new Channel<null>(requestRefresh),
    }).catch(() => null);
    requestRefresh();
  });
  return () => {
    current = false;
  };
});

$effect(() => {
  const checkout = activeCheckout;
  if (!checkout || !headRefreshRequests || busy || refreshingHead) return;

  const timer = globalThis.setTimeout(() => void refreshWorktreeHead(checkout), headRefreshDelay);
  return () => globalThis.clearTimeout(timer);
});

async function leaveReview(): Promise<void> {
  if (openReviewState?.kind === "comparison") await invoke("leave_comparison_review");
  comparisonUpdate = "current";
  localReviewUpdate = false;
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
  localReviewUpdate = false;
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
  if (reviewTab === "range") localReviewUpdate = false;
  startFileStream();
}

function savedReviewToRestore(): ReviewSession | null {
  if (!reviewRestoreIncomplete || activeProjectId === null) return null;

  const saved = reviewSessions.get(activeProjectId);
  return saved?.checkout === activeCheckout && saved.tab === reviewTab ? saved : null;
}

function restoreReviewView(saved: ReviewSession): void {
  layoutOverride = saved.layout ?? layoutOverride;
  const index = files.findIndex((file, fileIndex) => reviewFileKey(file, fileIndex) === saved.file);
  if (index !== -1) {
    activeFileIndex = index;
    positionToRestore = {
      index,
      offset   : saved.offset,
      collapsed: saved.collapsed,
    };
  }
  reviewRestoreIncomplete = false;
}

type ComparisonInput = { commit: string; } | ReviewSelection & { refresh?: boolean; };

// Git emits the complete path list before the hunks. Only show this intermediate
// state for slower reviews, keeping file navigation available while indexing.
async function openComparison(input: ComparisonInput, preserve: boolean): Promise<void> {
  const command = "commit" in input ? "open_commit" : "compare_revisions";
  const delay = 120;
  let active = true;
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
  const onPaths = new Channel<string[]>((names) => {
    if (!active || names.length === 0) return;
    timer = globalThis.setTimeout(() => {
      discovered = names.map(path => ({
        path,
        status      : "",
        previousPath: null,
        patch       : "",
      }));
    }, delay);
  });
  try {
    const session = await invoke<ComparisonSession>(command, {
      checkout: activeCheckout,
      ...input,
      onPaths,
    });
    showComparison(session, preserve);
    if (pendingFile !== null) {
      activeFileIndex = pendingFile;
      positionToRestore = {
        index    : pendingFile,
        offset   : 0,
        collapsed: null,
      };
    }
  } finally {
    active = false;
    globalThis.clearTimeout(timer);
    discovered = null;
    pendingFile = null;
  }
}

async function displayRange(next: ReviewSelection, refresh = false): Promise<void> {
  if (next.base && next.target) {
    const selection = refresh && openReviewState?.kind === "comparison" ? openReviewState.selection : null;
    await openComparison({
      base  : selection?.base ?? next.base,
      target: selection?.target ?? next.target,
      mode  : next.mode,
      ...refresh ? { refresh: true } : {},
    }, refresh);
  }
  range = next;
  const saved = savedReviewToRestore();
  if (!saved) return;

  const { base, target, mode } = saved.range;
  if (base === next.base && target === next.target && mode === next.mode) restoreReviewView(saved);
}

async function displayCommit(commit: string): Promise<void> {
  if (commit) await openComparison({ commit }, commit === selectedCommit);
  selectedCommit = commit;
  const saved = savedReviewToRestore();
  if (saved && (!saved.commit || saved.commit === commit)) restoreReviewView(saved);
}

async function displayWorktree(): Promise<void> {
  const patches = await invoke<WorktreePatch[]>("open_worktree_review", { checkout: activeCheckout });
  layoutOverride = patches.length > 0 ? await readReviewLayout(activeCheckout, null) : null;
  showWorktreeReview(patches);
  const saved = savedReviewToRestore();
  if (saved) restoreReviewView(saved);
  else reviewRestoreIncomplete = false;
}

async function updateRevisions(): Promise<void> {
  revisions = await invoke<Revisions>("open_worktree", { checkout: activeCheckout });
  if (reviewTab === "range") localReviewUpdate = false;
}

async function loadCommitReview(refreshRevisions = true): Promise<void> {
  if (refreshRevisions) await updateRevisions();
  const commitToRestore = savedReviewToRestore()?.commit;
  const history = await invoke<CommitHistoryPage>("open_commit_history", {
    checkout: activeCheckout,
    selected: commitToRestore || selectedCommit || null,
  });
  commitHistory = {
    tip          : history.tip,
    total        : history.total,
    pageSize     : history.pageSize,
    selectedIndex: history.selectedIndex,
    pages        : [history],
  };
  historyVersion++;
  if (commitToRestore && history.selectedIndex === null) {
    try {
      await displayCommit(commitToRestore);
      localReviewUpdate = false;
      return;
    } catch {
      error = "The saved commit is unavailable. Choose a commit to continue.";
    }
  }
  const index = (history.selectedIndex ?? 0) - history.offset;
  const selected = history.commits[index];
  if (!selected) await leaveReview();
  await displayCommit(selected?.id ?? "");
  localReviewUpdate = false;
}

async function selectReviewTab(tab: ReviewTab): Promise<void> {
  if (tab === reviewTab) return;

  await run(async () => {
    await leaveReview();
    reviewTab = tab;
    commitHistory = null;

    if (tab === "range") {
      if (!revisions?.hasHead) await updateRevisions();
      await displayRange(range);
    } else {
      await (tab === "worktree" ? displayWorktree() : loadCommitReview());
    }
    reviewRestoreIncomplete = false;
  });
}

function compare(next: ReviewSelection): void {
  void run(async () => {
    await displayRange(next);
    if (next.base && next.target) reviewRestoreIncomplete = false;
  });
}

function chooseCommit(commit: string): void {
  if (commit === selectedCommit && comparison && !reviewRestoreIncomplete) return;

  void run(async () => {
    await displayCommit(commit);
    reviewRestoreIncomplete = false;
  });
}

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface CheckoutFetch {
  checkout: string;
  revisions: Revisions;
}

interface OpeningCheckout {
  next: Revisions;
  fetching: Promise<CheckoutFetch> | null;
  retryFetch: boolean;
  startedAt: number;
}
/* eslint-enable @stylistic/key-spacing */

function sameCheckoutHead(current: Revisions, next: Revisions): boolean {
  return current.currentBranch === next.currentBranch && (current.headCommit ?? null) === (next.headCommit ?? null);
}

async function updateFetchedBranches(
  project: number,
  checkout: string,
  fetching: Promise<CheckoutFetch>,
): Promise<void> {
  const isActive = (): boolean => activeProjectId === project && checkout === activeCheckout;
  try {
    const fetched = await fetching;
    let next = fetched.checkout === checkout ? fetched.revisions : null;
    while (isActive() && revisions) {
      const previous = revisions;
      if (!next || !sameCheckoutHead(previous, next)) {
        // eslint-disable-next-line no-await-in-loop -- A concurrent HEAD refresh can require a fresh snapshot.
        next = await invoke<Revisions>("open_worktree", { checkout }).catch(() => null);
        if (!isActive()) return;
        if (revisions !== previous) {
          next = null;
          continue;
        }
      }
      const { branches, remoteBranches, syncedRemoteBranches, tags, defaultBranch } = next ?? fetched.revisions;

      // Refs are project-wide, but the incoming count belongs to the active checkout's HEAD.
      revisions = {
        ...previous,
        branches,
        remoteBranches,
        syncedRemoteBranches,
        tags,
        defaultBranch,
        upstreamBehind: next && sameCheckoutHead(previous, next) ? next.upstreamBehind : previous.upstreamBehind,
      };
      backgroundFetchError = "";
      return checkComparisonUpdate();
    }
  } catch (error_) {
    if (activeProjectId === project && projectFetchSeconds > 0) backgroundFetchError = String(error_);
  }
}

async function readOpeningCheckout(checkout: string, projectId: number, fallback = false): Promise<OpeningCheckout> {
  const startedAt = Date.now();
  const opening = invoke<Revisions>("open_worktree", { checkout });
  getReviewWorkerPool();
  const retryFetch = fallback && !!fetches.pending(projectId);
  const fetching = fetches.onOpen(projectId, checkout, fetchInterval(gitFetchSettings, projectId));

  // Opening can outlast a failed fetch. The active checkout reports the failure once opened.
  void fetching?.catch(() => null);
  const next = await opening;
  return {
    next,
    fetching,
    retryFetch,
    startedAt,
  };
}

$effect(() => {
  const restored = restoredRangeAfterFetch;
  if (!restored || busy) return;

  restoredRangeAfterFetch = null;
  if (range !== restored || reviewTab !== "range" || !revisions) return;

  const available = availableReviewRange(restored, revisions);
  if (available === restored) return;

  // Preserve the saved review until the user chooses another comparison.
  reviewRestoreIncomplete = true;
  void untrack(() => run(async () => {
    await leaveReview();
    range = available;
    error = unavailableRangeMessage;
  }));
});

async function retryOpenFetch(
  checkout: string,
  projectId: number,
  fetching: Promise<CheckoutFetch>,
): Promise<CheckoutFetch> {
  try {
    return await fetching;
  } catch (error_) {
    // The checkout that started the shared fetch could not be opened.
    if (activeCheckout !== checkout || projectFetchSeconds === 0 || syncing) throw error_;

    return fetches.start(projectId, checkout, true);
  }
}

$effect(() => {
  const project = activeProjectId;
  const seconds = projectFetchSeconds;
  if (typeof project !== "number" || seconds === 0) {
    backgroundFetchError = "";
    return;
  }

  return scheduleProjectFetch(seconds, () => {
    if (syncing || fetches.pending(project)) return;

    const checkout = activeCheckout;
    void updateFetchedBranches(project, checkout, fetches.start(project, checkout, true));
  }, fetchScheduleStart);
});

async function showCheckout(checkout: string, projectId: number, opening: OpeningCheckout): Promise<void> {
  const { next: nextRevisions, fetching } = opening;
  const saved = activeProjectId === projectId ? null : reviewSessions.get(projectId);
  await leaveReview();
  if (githubProject?.projectId !== projectId) {
    githubProject = null;
    fileSidebar.collapsed = false;
  }
  if (checkoutPullReview?.projectId !== projectId) checkoutPullReview = null;
  activeCheckout = checkout;
  gitActionStatus = "";
  if (activeProjectId !== projectId) {
    fetchScheduleStart = opening.startedAt;
    backgroundFetchError = "";
  }
  activeProjectId = projectId;
  applyCheckoutRevisions(checkout, nextRevisions);
  const result = fetching && (opening.retryFetch ? retryOpenFetch(checkout, projectId, fetching) : fetching);
  reviewSessions.opened(projectId);
  reviewRestoreIncomplete = false;
  if (saved?.checkout === checkout) {
    reviewRestoreIncomplete = true;
    reviewTab = saved.tab;
    const available = availableReviewRange(saved.range, nextRevisions);
    range = available;
    selectedCommit = saved.commit;
    commitHistory = null;
    if (result) {
      const restored = range;
      void updateFetchedBranches(projectId, checkout, result).then(() => {
        if (saved.tab === "range" && range === restored) restoredRangeAfterFetch = restored;
      });
    }
    if (saved.tab === "worktree") return displayWorktree();

    if (saved.tab === "range") {
      if (available !== saved.range) {
        error = unavailableRangeMessage;
        return;
      }
      return displayRange(range);
    }
    return loadCommitReview(false);
  }
  if (result) void updateFetchedBranches(projectId, checkout, result);
  const { defaultBranch, currentBranch } = nextRevisions;
  const base = defaultBranch === currentBranch ? "" : defaultBranch ?? "";
  range = {
    base,
    target: "HEAD",
    mode  : base ? "divergence" : "between",
  };
  selectedCommit = "";
  commitHistory = null;
  reviewTab = base ? "range" : "worktree";

  if (base) return displayRange(range);

  await displayWorktree();
  if (nextRevisions.hasHead && defaultBranch && defaultBranch === currentBranch && worktreeReview?.length === 0) {
    openReviewState = null;
    range = {
      base  : "HEAD",
      target: "",
      mode  : "divergence",
    };
    reviewTab = "range";
  }
}

async function openWorktree(checkout: string, projectId: number): Promise<void> {
  await showCheckout(checkout, projectId, await readOpeningCheckout(checkout, projectId));
}

async function selectLocalProject(project: Project): Promise<void> {
  const saved = reviewSessions.get(project.id);
  const remembered = project.worktrees.find(item => item.path === saved?.checkout);
  const checkouts = new Set([remembered?.path, project.mainCheckout, ...project.worktrees.map(item => item.path)]);
  let openError: unknown;
  for (const checkout of checkouts) {
    if (!checkout) continue;

    let opening: OpeningCheckout;
    try {
      // eslint-disable-next-line no-await-in-loop -- Stop after the first checkout that opens.
      opening = await readOpeningCheckout(checkout, project.id, Boolean(openError));
    } catch (error_) {
      openError = error_;
      continue;
    }
    return showCheckout(checkout, project.id, opening);
  }
  throw openError;
}

function showGitHubProject(project: GitHubProject): void {
  if (project !== checkoutPullReview && githubConnection.account !== project.account) return;

  if (!githubProject) {
    saveActiveReview();
    const position = reviewStream?.filePosition(selectedIndex);
    if (position) {
      const index = selectedIndex;
      positionToRestore = {
        index,
        ...position,
      };
    }
  }
  pullLayoutOverride = savedPullLayout(project);
  githubProject = project;
  checkoutPullReview = project.projectId === activeProjectId ? githubProject : null;
  if (checkoutPullReview) {
    saveCheckoutPulls(project.projectId, {
      fullName: project.repository.fullName,
      active  : true,
    });
  }
  error = "";
  fileSidebar.collapsed = false;
  reviewSessions.opened(project.projectId);
}

async function reopenGitHubProject(project: Project): Promise<void> {
  if (!isGitHubOnlyProject(project)) return;
  const { id, fullName, accountId } = project.githubRepository;
  const account = githubConnection.account;

  try {
    let repository: GitHubRepository;
    if (accountId && account?.id === accountId && !account.privateRepositories) {
      try {
        repository = await invoke<GitHubRepository>("github_repository", { fullName });
      } catch (error_) {
        if (!githubPublicRepositoryMissing(error_)) throw error_;
        repository = {
          id,
          fullName,
          public: false,
        };
      }
    } else if (accountId && account) {
      try {
        repository = await invoke<GitHubRepository>("github_project_repository", {
          accountId,
          repositoryId: id,
        });
      } catch (error_) {
        if (!githubRepositoryAccessDenied(error_)) throw error_;
        repository = await invoke<GitHubRepository>("github_repository", { fullName }).catch(() => {
          throw new Error(githubError(error_), { cause: error_ });
        });
      }
    } else {
      try {
        repository = await invoke<GitHubRepository>("github_repository", { fullName });
      } catch (error_) {
        if (!account || !githubPublicRepositoryMissing(error_)) throw error_;
        repository = await invoke<GitHubRepository>("github_project_repository", {
          accountId   : account.id,
          repositoryId: id,
        });
      }
    }
    if (repository.id !== id) throw new Error("The saved GitHub repository has moved or changed.");
    if (githubConnection.account !== account) return;
    showGitHubProject({
      projectId: project.id,
      account,
      repository,
      number   : null,
    });
  } catch (error_) {
    if (githubConnection.account !== account) return;
    if (githubSessionExpired(error_)) githubConnection.expire();
    throw new Error(githubError(error_), { cause: error_ });
  }
}

function closeGitHubProject(): void {
  githubProject = null;
  if (activeProjectId !== null) reviewSessions.opened(activeProjectId);
}

async function showCheckoutPulls(project: Project, requestedName?: string): Promise<void> {
  const remotes = pullRepositories(project);
  const primary = remotes[0];
  if (!primary) return;

  const preferred = requestedName ?? savedCheckoutPulls(project.id)?.fullName;
  const remembered = remotes.find(remote => remote.fullName.toLowerCase() === preferred?.toLowerCase());
  if (checkoutPullReview?.projectId === project.id
    && checkoutPullReview.repository.fullName.toLowerCase() === remembered?.fullName.toLowerCase()) {
    showGitHubProject(checkoutPullReview);
    return;
  }

  const account = githubConnection.account;
  let fullName = (remembered ?? primary).fullName.toLowerCase();
  if (!remembered && remotes.length > 1) {
    const upstream = remotes.length === 2 && remotes.find(remote => remote.name === "upstream");
    const parent = upstream && await invoke<string | null>("github_repository_parent", {
      fullName,
      accountId: account?.id ?? null,
    }).catch(() => null);
    if (githubConnection.account !== account || activeProjectId !== project.id) return;
    if (!upstream || !parent || parent.toLowerCase() !== upstream.fullName.toLowerCase()) {
      choosingPullRepository = project;
      return;
    }
    fullName = upstream.fullName.toLowerCase();
  }

  try {
    const repository = await invoke<GitHubRepository>("github_repository", {
      fullName,
      accountId: account?.id ?? null,
    });
    if (githubConnection.account !== account || activeProjectId !== project.id) return;

    showGitHubProject({
      projectId: project.id,
      account,
      repository,
      number   : null,
    });
  } catch (error_) {
    if (githubConnection.account !== account || activeProjectId !== project.id) return;
    if (remotes.length > 1 && !requestedName) {
      choosingPullRepository = project;
      return;
    }
    if (!account && githubPublicRepositoryMissing(error_)) {
      openSettings("github");
      return;
    }
    if (githubSessionExpired(error_)) githubConnection.expire();
    throw new Error(githubError(error_), { cause: error_ });
  }
}

async function selectProject(...choices: Project[]): Promise<void> {
  let openError: unknown;
  for (const project of choices) {
    if (!projectIsVisible(project)) continue;

    try {
      if (isGitHubOnlyProject(project)) {
        // eslint-disable-next-line no-await-in-loop -- Prefer the first available project in sidebar order.
        await reopenGitHubProject(project);
        if (githubProject?.projectId === project.id) return;
      } else {
        // eslint-disable-next-line no-await-in-loop -- Only try the next project if this one fails to open.
        await selectLocalProject(project);
        if (savedCheckoutPulls(project.id)?.active) {
          // eslint-disable-next-line no-await-in-loop -- Restore the selected checkout's review before returning.
          await showCheckoutPulls(project);
        }
        return;
      }
    } catch (error_) {
      openError = error_;
    }
  }
  if (openError) throw openError;
}

onMount(() => {
  const restoringGitHub = githubConnection.restore();
  void invoke<boolean>("desktop_updates_enabled").then((enabled) => {
    if (enabled) void checkForAppUpdate(false);
  })
    .catch(() => false);
  void run(async () => {
    const [loadedProjects, homePrefix, lastProjectId] = await Promise.all([
      invoke<Project[]>("list_projects"),
      invoke<string | null>("checkout_home_prefix").catch(() => null),
      reviewSessions.load().catch(() => null),
      loadGitFetchSettings(),
    ]);
    projects = loadedProjects;
    checkoutHomePrefix = homePrefix;
    pinnedProjectIds = projects.flatMap(({ id, pinPosition }) => {
      if (typeof pinPosition !== "number") return [];
      return [
        {
          id,
          pinPosition,
        },
      ];
    })
      .toSorted((first, second) => first.pinPosition - second.pinPosition)
      .map(({ id }) => id);
    const lastProject = projects.find(project => project.id === lastProjectId);
    if (!lastProject) return;

    if (isGitHubOnlyProject(lastProject)) {
      await restoringGitHub;
      if (!lastProject.githubRepository.accountId
        || lastProject.githubRepository.accountId === githubConnection.account?.id) {
        const checkout = checkoutForRepository(lastProject.githubRepository.fullName);
        if (checkout) {
          await selectProject(checkout);
          return;
        }
      }
    }
    if (canOpenProject(lastProject)) {
      if (savedCheckoutPulls(lastProject.id)?.active) await restoringGitHub;
      await selectProject(lastProject);
    } else {
      error = lastProject.worktreeError ?? `Cannot reopen ${ lastProject.name }. Its worktree is unavailable.`;
    }
  });
  const timer = globalThis.setInterval(() => void checkComparisonUpdate(), comparisonUpdateInterval);
  const localTimer = globalThis.setInterval(() => {
    // Worktree probes can regenerate patches, so only poll the foreground window.
    if (globalThis.document.hasFocus()) void checkLocalReviewUpdate();
  }, localReviewUpdateInterval);
  globalThis.addEventListener("pagehide", saveActiveReview);
  const closeListener = getCurrentWindow().onCloseRequested(async () => {
    saveActiveReview();
    await reviewSessions.flush();
  })
    .catch(() => null);
  return () => {
    githubConnection.dispose();
    globalThis.clearInterval(timer);
    globalThis.clearInterval(localTimer);
    if (positionSaveTimer !== null) globalThis.clearTimeout(positionSaveTimer);
    globalThis.removeEventListener("pagehide", saveActiveReview);
    void closeListener.then(unlisten => unlisten?.());
  };
});

async function selectReviewMode(mode: ReviewMode): Promise<void> {
  const document = globalThis.document;
  const initialFocus = document.activeElement;
  if (mode === "pulls") {
    if (githubProject || !activeProject) return;

    const project = activeProject;
    await run(() => showCheckoutPulls(project));
  } else {
    if (viewingCheckoutPulls && githubProject) {
      saveCheckoutPulls(githubProject.projectId, {
        fullName: githubProject.repository.fullName,
        active  : false,
      });
      closeGitHubProject();
    }
    await selectReviewTab(mode);
  }
  await tick();
  const focus = document.activeElement;
  const lostFocus = focus === document.body && !initialFocus?.isConnected;
  if (!settingsOpen && initialFocus?.matches("[role=tab]") && (focus === initialFocus || lostFocus)) {
    const current = githubProject ? "pulls" : reviewTab;
    globalThis.document.querySelector<HTMLButtonElement>(`#review-tab-${ current }`)?.focus({ preventScroll: true });
  }
}

async function openProject(project: Project): Promise<void> {
  projectSidebar.dismiss();
  if (project.id === selectedProjectId) return;

  if (project.id === activeProjectId) {
    closeGitHubProject();
    if (savedCheckoutPulls(project.id)?.active) await run(() => showCheckoutPulls(project));
  } else if (canOpenProject(project)) {
    await run(() => selectProject(project));
  }
}

async function openSearchResult(project: Project): Promise<boolean> {
  await openProject(project);
  await tick();
  return selectedProjectId === project.id && (projectList?.focusProject(project.id) ?? false);
}

async function renameProject(project: Project, name: string): Promise<void> {
  busy = true;
  try {
    const savedName = await invoke<string>("rename_project", {
      projectId: project.id,
      name,
    });
    project.name = savedName;
    if (projectIsVisible(project)) projectAnnouncement = `Project renamed to ${ savedName }.`;
  } finally {
    busy = false;
  }
}

async function saveProjectSidebar(ids: number[], visibility: ProjectVisibility | null): Promise<void> {
  await invoke("save_project_sidebar", {
    previousPinnedProjectIds: pinnedProjectIds,
    pinnedProjectIds        : ids,
    visibility,
  });
  pinnedProjectIds = ids;
}

async function saveProjectPins(ids: number[], announcement: string): Promise<void> {
  await run(async () => {
    await saveProjectSidebar(ids, null);
    projectAnnouncement = announcement;
  });
}

async function clearActiveProject(): Promise<void> {
  try {
    await leaveReview();
  } finally {
    activeProjectId = null;
    checkoutPullReview = null;
    activeCheckout = "";
    revisions = null;
    openReviewState = null;
    commitHistory = null;
    gitActionStatus = "";
  }
}

async function closeProject(project: Project): Promise<void> {
  if (project.id !== selectedProjectId) return;

  if (githubProject) closeGitHubProject();
  if (activeProjectId === project.id) await run(clearActiveProject);
  await tick();
  projectList?.focusProject(project.id);
}

async function removeProject(project: Project): Promise<void> {
  await run(async () => {
    const pinnedIndex = pinnedProjectIds.indexOf(project.id);
    const wasActive = selectedProjectId === project.id;
    await saveProjectSidebar(pinnedProjectIds.filter(id => id !== project.id), {
      projectId: project.id,
      removed  : true,
    });
    projects = projects.filter(item => item.id !== project.id);
    removeProjectSnapshots(project.id);
    if (projectIsVisible(project)) {
      projectUndo = {
        project,
        pinnedIndex,
        wasActive,
      };
      projectAnnouncement = `${ project.name } removed from Diffest.`;
    }
    if (githubProject?.projectId === project.id) closeGitHubProject();
    if (activeProjectId === project.id) await clearActiveProject();
    if (!wasActive || activeProjectId !== null) return;

    const ordered = new Set([...pinnedProjectIds, ...visibleProjects.map(item => item.id)]);
    const remaining = [...ordered].flatMap((id) => {
      const item = visibleProjects.find(candidate => candidate.id === id);
      return item && canOpenProject(item) ? [item] : [];
    });
    await selectProject(...remaining);
  });
  await tick();
  if (projectUndo?.project.id === project.id) undoProjectButton?.focus();
  else projectList?.focusActions(project.id);
}

function upsertProject(project: Project): void {
  projects = [...projects.filter(item => item.id !== project.id), project]
    .toSorted((first, second) => first.id - second.id);
}

async function undoProjectRemoval(): Promise<void> {
  const removal = projectUndo;
  if (!removal) return;

  const { project, pinnedIndex, wasActive } = removal;
  await run(async () => {
    const ids = [...pinnedProjectIds];
    if (pinnedIndex >= 0) ids.splice(pinnedIndex, 0, project.id);
    await saveProjectSidebar(ids, {
      projectId: project.id,
      removed  : false,
    });
    upsertProject(project);
    projectUndo = null;
    if (projectIsVisible(project)) projectAnnouncement = `${ project.name } restored.`;
    await loadGitFetchSettings();
    if ((wasActive || selectedProjectId === null) && canOpenProject(project)) await selectProject(project);
  });
  await tick();
  if (projectUndo === removal) undoProjectButton?.focus();
  else projectList?.focusActions(project.id);
}

function addToProjects(project: Project): void {
  upsertProject(project);
  if (projectUndo?.project.id === project.id) projectUndo = null;
}

async function openRegistration({ project, checkout }: Registration): Promise<void> {
  addToProjects(project);
  await loadGitFetchSettings();
  await openWorktree(checkout, project.id);
}

function chooseAddProject(value: string): void {
  if (value === "github" || value === "clone") {
    addProjectDialog = value;
    return;
  }
  void run(async () => {
    const registration = await invoke<Registration | null>("register_project");
    if (registration) await openRegistration(registration);
  });
}

async function addGitHubProject(
  account: GitHubAccount | null,
  repository: GitHubRepository,
  number: number | null,
): Promise<void> {
  const existing = projectForRepository(repository);
  const project = existing ?? await invoke<Project>("github_add_project", {
    accountId: account?.id ?? null,
    repository,
  });
  if (!existing) addToProjects(project);
  if (githubConnection.account !== account) return;
  if (!isGitHubOnlyProject(project) && activeProjectId !== project.id) {
    saveActiveReview();
    await selectLocalProject(project);
  }
  if (githubProject?.projectId === project.id && githubProject.repository.id === repository.id
    && number === null) return;

  showGitHubProject({
    projectId: project.id,
    account,
    repository,
    number,
  });
}

async function closeAddProject(): Promise<void> {
  addProjectDialog = null;
  await tick();
  if (!settingsOpen) addProjectButton?.focus();
}

function reviewStatus(fileCount: number, reviewedCount: number): string {
  return fileCount === reviewedCount ? "Reviewed" : `${ reviewedCount } of ${ fileCount } reviewed`;
}

function markFiles(displayed: Comparison, indices: number[], reviewed: boolean): void {
  void run(async () => {
    const current = openReviewState;
    if (current?.kind !== "comparison" || comparisonUpdate === "branch_deleted") return;

    const filesToMark = indices.length === 1 ? { fileIndex: indices[0] } : { fileIndices: indices };
    const progress = current.progress
      ? await invoke<CommitReviewProgress | null>("set_commit_file_reviewed", {
          checkout: activeCheckout,
          id      : current.progress.summary.id,
          ...filesToMark,
          reviewed,
        })
      : await invoke<CommitReviewProgress>("start_commit_review", {
          checkout  : activeCheckout,
          comparison: displayed,
          selection : current.selection,
          layout    : layoutOverride,
          ...filesToMark,
        });
    openReviewState = {
      ...current,
      progress,
    };
  });
}

function switchBranch(reference: string): void {
  const projectId = activeProjectId;
  if (reference === revisions?.currentBranch || typeof projectId !== "number") return;

  const checkout = activeCheckout;
  void run(async () => {
    const next = await invoke<Revisions>("switch_branch", {
      checkout,
      branch: reference,
    });
    applyCheckoutRevisions(checkout, next);
    gitActionStatus = "";
    await leaveReview();
    if (reviewTab === "worktree") {
      await displayWorktree();
    } else if (reviewTab === "commit") {
      selectedCommit = "";
      await loadCommitReview(false);
    } else {
      await displayRange(range);
    }
  });
}

function synchronize(action: GitAction): void {
  const project = activeProjectId;
  if (typeof project !== "number") return;

  const fetching = action === "fetch";
  if (!fetching && (!revisions?.currentBranch || !revisions.hasHead)) return;

  void run(async () => {
    gitActionStatus = "";
    gitActionFailed = false;
    backgroundFetchError = "";
    syncing = true;
    const checkout = activeCheckout;
    try {
      const pending = fetches.pending(project);
      if (fetching) {
        const shared = await pending?.catch(() => null);
        if (shared) {
          revisions = await invoke<Revisions>("open_worktree", { checkout });
        } else {
          const fetched = await fetches.start(project, checkout, false);
          revisions = fetched.revisions;
        }
      } else {
        await pending?.catch(() => null);
        revisions = await invoke<Revisions>("pull_revisions", {
          checkout,
          rebase: action === "rebase",
        });
      }
      backgroundFetchError = "";
      gitActionStatus = fetching ? "Branches updated." : "Branch updated.";
    } catch (error_) {
      gitActionFailed = true;
      gitActionStatus = String(error_);

      // Git may have fetched refs or changed the worktree before failing.
      revisions = await invoke<Revisions>("open_worktree", { checkout }).catch(() => revisions);
    } finally {
      syncing = false;
    }
    if (!fetching && reviewTab === "worktree") await displayWorktree();
    else if (!fetching && reviewTab === "commit") await loadCommitReview(false);
    else await checkComparisonUpdate();
    if (reviewTab === "range" && openReviewState === null && !gitActionFailed) localReviewUpdate = false;
  });
}

async function refreshComparison(button: HTMLButtonElement): Promise<void> {
  const { document } = globalThis;
  const hadFocus = document.activeElement === button;
  await run(async () => {
    refreshingReview = true;
    try {
      if (reviewTab === "worktree") await displayWorktree();
      else if (reviewTab === "commit") await loadCommitReview();
      else if (range.base && range.target) await displayRange(range, !!comparison);
      else await updateRevisions();
    } finally {
      refreshingReview = false;
    }
  });
  await tick();
  const lostFocus = hadFocus && !button.isConnected && document.activeElement === document.body;
  if (lostFocus) fileSidebar.button?.focus({ preventScroll: true });
}

async function refreshPullReview(button: HTMLButtonElement): Promise<void> {
  const { document } = globalThis;
  const hadFocus = document.activeElement === button;
  const current = pullReview;
  await current?.refresh();
  await tick();
  const lostFocus = hadFocus && !button.isConnected && document.activeElement === document.body;
  if (lostFocus && current === pullReview) fileSidebar.button?.focus({ preventScroll: true });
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

function setFilesViewed(indices: number[], reviewed: boolean): void {
  const changed = indices.filter(index => viewedIndices.has(index) !== reviewed);
  if (changed.length === 0) return;

  const patches = worktreeReview;
  if (patches) {
    const fingerprints = changed.map(index => patches[index].fingerprint);
    void run(async () => {
      const next = await invoke<WorktreePatch[]>("set_worktree_patch_reviewed", {
        checkout: activeCheckout,
        ...fingerprints.length === 1 ? { fingerprint: fingerprints[0] } : { fingerprints },
        reviewed,
      });
      showWorktreeReview(next);
    });
  } else if (comparison) {
    markFiles(comparison, changed, reviewed);
  }
}

function toggleFileReviewed(index: number): void {
  setFilesViewed([index], !viewedIndices.has(index));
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

{#snippet sidebarToggle(sidebar: Sidebar)}
  <Button variant="quiet" class="sidebar-toggle" aria-controls={sidebar.id} bind:element={sidebar.button}
    aria-expanded={sidebar.visible} aria-label={sidebar.action} aria-keyshortcuts={sidebar.projects ? "[" : "]"}
    title={`${ sidebar.action }  ${ sidebar.projects ? "[" : "]" }`} disabled={settingsOpen}
    onpointerenter={event => sidebar.enter(event)} onpointerleave={() => sidebar.leave()} onclick={() => sidebar.toggle()}>
    <Icon icon={sidebar.projects ? panelLeft : panelRight} class="ui-icon" aria-hidden="true" />
  </Button>
{/snippet}

{#snippet resizeFiles()}
  {#if fileSidebar.docked}
    <SidebarResizer side="right" controls="changed-files" label="Files sidebar width" width={filesWidth}
      minWidth={filesMinWidth} maxWidth={filesMaxWidth} defaultWidth={filesDefaultWidth}
      onresize={width => { preferredFilesWidth = width; }} />
  {/if}
{/snippet}

{#snippet checkoutPullTabs()}
  <ReviewTabs mode="pulls" supportsPulls {busy} onselect={mode => void selectReviewMode(mode)} />
  {#each ["worktree", "commit", "range"] as mode (mode)}
    <div id={`review-panel-${ mode }`} role="tabpanel" aria-labelledby={`review-tab-${ mode }`} hidden></div>
  {/each}
{/snippet}

<svelte:window bind:innerWidth={windowWidth} onkeydown={shortcut} onfocus={() => {
  if (activeCheckout) headRefreshRequests++;
  void refreshReviewSettings();
  void checkComparisonUpdate();
  void checkLocalReviewUpdate();
}} />

<div class={[
  "grid h-dvh grid-rows-[var(--ui-title-bar-height)_auto_minmax(0,1fr)] transition-[grid-template-columns] duration-260 ease-sidebar motion-reduce:transition-none",
  "has-[[data-resizing]]:transition-none",
  !projectSidebar.docked ? "grid-cols-[0px_minmax(0,1fr)]" : "grid-cols-[var(--projects-width)_minmax(0,1fr)]",
]} style:--projects-width={`${ projectsWidth }px`}>
  <div class="col-span-full row-start-1 border-be border-divider bg-toolbar" aria-hidden="true"></div>
  <div class="col-start-1 row-start-1 overflow-hidden" aria-hidden="true">
    <div class="box-border h-full border-e border-be border-divider bg-(--ui-projects-cap)"></div>
  </div>
  <main class="contents" inert={settingsOpen}>
  <WindowTitleBar>
    {#snippet projects()}
      {@render sidebarToggle(projectSidebar)}
      {#if projectSidebar.docked}
        <span class="shrink-0 font-[650] [.windows_&]:[app-region:drag]" data-tauri-drag-region>Projects</span>
      {/if}
    {/snippet}
    {#snippet files()}
      {#if revisions || githubProject}{@render sidebarToggle(fileSidebar)}{/if}
    {/snippet}
  </WindowTitleBar>

  <!-- Only the bundled Pierre symbols are inserted. Project paths never enter the SVG markup. -->
  <div class="absolute size-0 overflow-hidden" aria-hidden="true">{@html getBuiltInSpriteSheet("complete")}</div>
  <header class="app-bar @container/toolbar relative z-4 col-start-2 row-start-2 box-border flex min-h-(--ui-toolbar-height) min-w-0
    items-center gap-4 border-be border-divider bg-surface px-[1.4rem] py-[0.35rem]">
    <div class="flex min-w-0 flex-1 items-center gap-[0.45rem]">
      {#snippet projectIdentity(name: string, repository?: string)}
        {#if !projectSidebar.docked}
          {@render projectList?.toolbarIcon()?.()}
        {/if}
        <span class={["truncate text-[14px] font-[650] text-foreground",
          (!githubProject || viewingCheckoutPulls) && "max-w-[min(14rem,17vw,23cqi)]"]} title={name}>{name}</span>
        {#if !projectSidebar.docked && repository}
          <RepositoryLink {repository} onfailure={failed => { failedLinkProject = failed ? selectedProjectId : null; }} />
        {/if}
      {/snippet}
      {#if githubProject && !viewingCheckoutPulls}
        {@render projectIdentity(githubProject.repository.fullName, githubProject.repository.fullName)}
      {:else if activeProject}
        {@const project = activeProject}
        {@render projectIdentity(project.name, project.githubRepository?.fullName)}
        <div class="flex min-w-[220px] flex-1 items-center gap-1">
          <WorktreePicker {project} checkout={activeCheckout} {checkoutLabel} {busy}
            onselect={path => { void run(() => openWorktree(path, project.id)); }} />
          {#if revisions}
            <span class="shrink-0 text-muted" aria-hidden="true">/</span>
            <Picker id="branch-picker" label="Branch" value={revisions.currentBranch ?? ""} groups={checkoutBranches}
              placeholder={branchLabel} disabled={busy || checkoutBranches.length === 0} minMenuWidth={224}
              title={revisions.currentBranch ? branchLabel : `Detached HEAD · ${ revisions.headCommit ?? branchLabel }`}
              class={revisions.currentBranch ? "" : "[&_.ui-picker-value]:font-mono"}
              onselect={switchBranch}>
              {#snippet icon()}
                <Icon icon={revisions?.currentBranch ? gitBranch : gitCommitHorizontal} class="ui-icon" aria-hidden="true" />
              {/snippet}
            </Picker>
          {/if}
        </div>
      {:else}
        <span class="truncate text-muted">Local Git review</span>
      {/if}
      <div class="ms-auto flex shrink-0 items-center gap-[0.45rem]">
        {#if githubProject}
          {#if pullRefreshStatus}
            {@const refreshing = pullRefreshStatus === "refreshing"}
            <span class="sr-only" role="status">{refreshing ? "Refreshing review…" : "New changes available"}</span>
            <Button id="github-refresh-review" class="review-refresh inline-flex shrink-0 items-center gap-1.5"
              title="Refresh review" disabled={busy || refreshing} aria-busy={refreshing}
              onclick={event => void refreshPullReview(event.currentTarget)}>
              <Icon icon={rotateCw} class={["ui-icon", refreshing && "motion-safe:animate-spin"]} aria-hidden="true" />
              {refreshing ? "Refreshing…" : "Refresh"}
            </Button>
          {/if}
          <DiffLayoutControl value={pullLayout} label="Diff layout" disabled={busy} onselect={next => {
            pullLayoutOverride = next;
            if (githubProject) savePullLayout(githubProject, next);
          }} />
        {:else}
          <span class="sr-only" role="status">{canRefreshReview && comparisonUpdate !== "branch_deleted"
            ? "Review update available" : ""}</span>
          {#if comparisonUpdate === "branch_deleted"}
            <span class="text-[0.75rem] whitespace-nowrap text-accent" role="status">Branch deleted</span>
          {:else if canRefreshReview || refreshingReview}
            <Button id="worktree-review" class="review-refresh inline-flex shrink-0 items-center gap-1.5"
              onclick={event => { void refreshComparison(event.currentTarget); }}
              title="Refresh review" disabled={busy} aria-busy={refreshingReview}>
              <Icon icon={rotateCw} class={["ui-icon", refreshingReview && "motion-safe:animate-spin"]} aria-hidden="true" />
              {refreshingReview ? "Refreshing…" : "Refresh"}
            </Button>
          {/if}
          {#if files.length}
            <DiffLayoutControl value={layout} label="Diff layout" disabled={busy} onselect={switchLayout} />
          {/if}
        {/if}
      </div>
    </div>
    {#if revisions && (!githubProject || viewingCheckoutPulls)}
      <div class="flex items-center gap-[0.45rem]">
        <GitActions {busy} {syncing} {backgroundFetchError}
          canPull={!!revisions.currentBranch && revisions.hasHead} upstreamBehind={revisions.upstreamBehind ?? 0} onaction={synchronize} />
      </div>
    {/if}
  </header>

  <div class="pointer-events-none fixed right-3 bottom-3 z-20 w-fit max-w-[min(24rem,calc(100vw-1.5rem))]">
    <div class={[
      "flex items-start gap-2 rounded-md border bg-surface p-2 shadow-md",
      notification ? "pointer-events-auto" : "sr-only",
      notificationFailed ? "border-removed-ink" : "border-divider",
    ]}>
      <p id="git-action-status" class="m-0 max-h-40 min-w-0 flex-1 overflow-auto overscroll-none px-1 py-1.5 whitespace-pre-wrap wrap-anywhere"
        role={notificationFailed ? "alert" : "status"}>{notification}</p>
      {#if notification}
        <Button variant="quiet" aria-label="Dismiss Git notification" onclick={() => {
          if (failedLinkProject !== null) failedLinkProject = null;
          else gitActionStatus = "";
        }}>
          <Icon icon={x} class="ui-icon" aria-hidden="true" />
        </Button>
      {/if}
    </div>
  </div>

  <WorkspaceSidebar sidebar={projectSidebar}>
    <header class="workspace-sidebar-header">
      <ProjectSearch projects={visibleProjects} activeProjectId={selectedProjectId} {checkoutLabel}
        disabled={busy || !projectSidebar.visible || settingsOpen}
        onopen={openSearchResult} />
      <Picker id="add-project" label="Add Project" title="Add Project" iconOnly="quiet" actionMenu value=""
        class="[&_.ui-picker-detail]:whitespace-normal" minMenuWidth={264} disabled={busy} bind:trigger={addProjectButton}
        groups={[{ choices: addProjectOptions }]} onselect={chooseAddProject}>
        {#snippet icon()}<Icon icon={plus} class="ui-icon" aria-hidden="true" />{/snippet}
        {#snippet optionIcon(option)}
          {@const icon = addProjectOptions.find(choice => choice.value === option.value)?.icon}
          {#if icon}<Icon {icon} class="ui-icon text-muted" aria-hidden="true" />{/if}
        {/snippet}
      </Picker>
    </header>
    <div class="min-h-0 flex-1 overflow-auto overscroll-none">
      <ProjectList bind:this={projectList} projects={visibleProjects} {pinnedProjectIds} activeProjectId={selectedProjectId} {busy} {checkoutLabel}
        onopen={project => void openProject(project)} onclose={project => void closeProject(project)} onpins={saveProjectPins} onrename={renameProject}
        onremove={project => void removeProject(project)} />
    </div>
    <div>
      <span class="sr-only" role="status">{projectAnnouncement}</span>
      {#if projectUndo}
        <div class="flex min-w-0 flex-wrap items-center justify-between gap-1 border-bs border-divider px-2 py-1">
          <span class="min-w-0 wrap-anywhere text-[0.85rem] text-muted">{projectUndo.project.name} removed</span>
          <Button bind:element={undoProjectButton} variant="text" aria-label="Undo project removal" disabled={busy}
            onclick={() => void undoProjectRemoval()}>Undo</Button>
        </div>
      {/if}
    </div>
    <footer class="workspace-sidebar-footer relative z-2">
      <div class="flex min-w-0 items-center gap-[0.3rem]">
        <!-- Pressing the static brand must not keep a sidebar preview open. -->
        <h1 class="m-0 cursor-default text-[1rem] select-none" onpointerdown={event => event.stopPropagation()}>
          <WorkspaceBrand />
        </h1>
        {#if updateAction}
          <div class="group/update grid shrink-0 place-items-center motion-safe:transition motion-safe:duration-180
            motion-safe:starting:translate-y-[2px] motion-safe:starting:scale-90 motion-safe:starting:opacity-0">
            <Button variant="quiet" aria-label={updateError ? `${ updateAction }. ${ updateError }` : updateAction}
              class={["relative disabled:opacity-[0.83]", updateError ? "text-removed-ink" : "text-accent"]}
              disabled={updateDisabled} onclick={applyAppUpdate}>
              <Icon icon={updatePhase === "available" ? downloadIcon : rotateCw}
                class={["ui-icon", updateInfo.working && "motion-safe:animate-spin"]} aria-hidden="true" />
              {#if updatePhase === "downloading" && updatePercent !== null}
                <span class="absolute inset-x-1 bottom-0.5 h-0.5 overflow-hidden rounded bg-divider" aria-hidden="true">
                  <span class="block h-full rounded bg-accent motion-safe:transition-[width] motion-safe:duration-80"
                    style:width={`${ updatePercent }%`}></span>
                </span>
              {/if}
            </Button>
            <span aria-hidden="true" class="pointer-events-none absolute inset-x-0 bottom-full mx-auto box-border w-max
              max-w-[calc(100%-16px)] rounded-md bg-foreground
              px-[9px] py-[5px] text-center text-[11.5px] leading-4 text-canvas tabular-nums opacity-0 shadow-md
              group-focus-within/update:opacity-100 group-hover/update:opacity-100 motion-safe:transition-opacity
              motion-safe:group-hover/update:delay-280">{updateError || updateAction}</span>
          </div>
        {/if}
        <span class="sr-only" role="status">{updateAction && (updateError || (updatePhase === "downloading" ? "Downloading update" : updateAction))}</span>
      </div>
      <Button variant="quiet" class={[
        "relative",
        settingsAnnouncement && "after:absolute after:top-[0.12rem] after:right-[0.12rem] after:size-[0.35rem] after:rounded-full after:bg-removed-ink after:content-['']",
      ]}
        bind:element={settingsButton} title="Settings"
        aria-label={settingsAnnouncement ? "Settings, error" : "Settings"}
        disabled={updatePhase === "installing" || updatePhase === "restart"} onclick={() => openSettings()}>
        <Icon icon={settingsIcon} class="ui-icon" aria-hidden="true" />
      </Button>
    </footer>
  </WorkspaceSidebar>
  {#if projectSidebar.docked}
    <SidebarResizer side="left" controls="projects" label="Projects sidebar width" width={projectsWidth}
      minWidth={projectsMinWidth} maxWidth={projectsMaxWidth} defaultWidth={projectsDefaultWidth}
      onresize={width => { preferredProjectsWidth = width; }} />
  {/if}

  <section class={[
    "relative col-start-2 row-start-3 flex min-h-0 min-w-0 flex-col",
    !githubProject && !files.length && "overflow-auto overscroll-none",
  ]} aria-label="Review workspace" aria-busy={busy}>
    <span class="sr-only" aria-live="polite">{settingsAnnouncement}</span>
    {#if error}
      <p class="m-0 bg-removed px-[0.85rem] py-[0.55rem] wrap-anywhere text-removed-ink" role="alert">{error}</p>
    {/if}
    {#if mountedGitHubProject}
      {@const opened = mountedGitHubProject}
      {@const active = githubProject === opened}
      {#key opened}
        <GitHubReview bind:this={pullReview} project={opened} account={githubConnection.account} {active}
          sidebar={fileSidebar} visible={active && !settingsOpen} {filesWidth}
          {pullCatalogs} {fileSidebarLayout} layout={pullLayout} {theme} categoryVersion={pullCategoryVersion}
          mainCheckout={opened === checkoutPullReview ? mainCheckout : null}
          checkout={opened === checkoutPullReview ? activeCheckout || mainCheckout || "" : ""}
          repositories={opened === checkoutPullReview && activeProject ? pullRepositories(activeProject) : []}
          connectionExpired={githubConnection.expired} onsettings={() => openSettings("github")}
          onrefreshstatus={status => { pullRefreshStatus = status; }}
          onrepository={name => {
            const project = activeProject;
            if (project) void run(() => showCheckoutPulls(project, name));
          }} resize={resizeFiles} reviewTabs={viewingCheckoutPulls ? checkoutPullTabs : undefined}
          onexpired={() => githubConnection.expire()} />
      {/key}
    {/if}
    {#if !githubProject && revisions}
      <div class={[
        "grid min-h-0 min-w-0 flex-1 transition-[grid-template-columns] duration-260 ease-sidebar motion-reduce:transition-none",
        "has-[[data-resizing]]:transition-none",
        !fileSidebar.docked ? "grid-cols-[minmax(0,1fr)_0px]" : "grid-cols-[minmax(0,1fr)_var(--files-width)]",
      ]} style:--files-width={`${ filesWidth }px`}>
        {#if discovered}
          <p class="m-0 p-5 text-muted wrap-anywhere" role="status">Loading diff for {files[selectedIndex]?.path}…</p>
        {:else if files.length}
          {#key reviewSession}
            <ReviewStream {files} order={orderedIndices} {categories} {reviewedFiles} worktree={worktreeReview} {comparison} checkout={activeCheckout} {theme}
              {layout} patches={patchSummaries} {sizeChange} busy={busy || comparisonUpdate === "branch_deleted"}
              onactivefile={index => { activeFileIndex = index; }} onscroll={saveReviewPosition}
              onreview={toggleFileReviewed} onstage={stageWorktreePatch} bind:this={reviewStream} />
          {/key}
        {:else}
          <div class="min-w-0 overflow-auto overscroll-none px-5 pt-[12vh] text-center">
            {#if busy}
              <p class="m-0 text-muted">Loading review…</p>
            {:else if openReviewState}
              <Icon icon={check} class="mx-auto mb-2 block size-6 text-added-ink" aria-hidden="true" />
              <h2 class="m-0 text-[1.1rem]">{worktreeReview ? "No uncommitted changes." : "No differences."}</h2>
            {:else if !error}
              <h2 class="m-0 text-[1.1rem]">
                {#if reviewTab !== "range"}No commits yet.
                {:else if range.base && !range.target}Choose a target branch to compare.
                {:else}Choose branches to compare.
                {/if}
              </h2>
            {/if}
          </div>
        {/if}
        <WorkspaceSidebar sidebar={fileSidebar}>
          <ReviewTabs mode={reviewTab} supportsPulls={Boolean(activeProject?.githubRepository)} {busy}
            onselect={mode => void selectReviewMode(mode)} />
          {#if activeProject?.githubRepository}
            <div id="review-panel-pulls" role="tabpanel" aria-labelledby="review-tab-pulls" hidden></div>
          {/if}
          <ReviewSelector tab={reviewTab} {revisions} {range} checkout={activeCheckout}
            commit={selectedCommit} {commitHistory} {historyVersion} patches={worktreeReview}
            onhistorypages={pages => {
              if (commitHistory) commitHistory = {
                ...commitHistory,
                pages,
              };
            }}
            {busy} oncompare={compare} oncommit={chooseCommit} />
          {#key reviewSession}
            <ReviewFiles layout={fileSidebarLayout} {groups} {paths} {files} worktree={discovered ? null : worktreeReview} {patchSummaries}
              {lineTotals} reviewedCount={discovered ? 0 : reviewedFileCount}
              status={discovered ? "Indexing changes…" : files.length || review ? reviewStatus(files.length, reviewedFileCount) : ""}
              {sizeChange} selected={selectedIndex} viewed={discovered ? new Set() : viewedIndices} disabled={busy || comparisonUpdate === "branch_deleted"}
              onselect={jumpToFile} onreview={setFilesViewed} />
          {/key}
        </WorkspaceSidebar>
        {@render resizeFiles()}
      </div>
    {:else if !githubProject}
      <div class="mx-auto my-auto max-w-[26rem] px-6 pb-[10vh] text-center">
        <img class="mb-3 size-14" src="/favicon.png" alt="" />
        <h2 class="m-0 text-[20px] tracking-tight">Open a project</h2>
        <p class="mt-2 mb-5 text-muted">Choose a local Git checkout or review a GitHub pull request without cloning.</p>
        <div class="flex flex-wrap justify-center gap-2">
          <Button variant="primary" disabled={busy} onclick={() => chooseAddProject("local")}>Open checkout</Button>
          <Button disabled={busy} onclick={() => chooseAddProject("github")}>Add GitHub repository</Button>
        </div>
      </div>
    {/if}
  </section>
  </main>
</div>
{#if choosingPullRepository}
  {@const project = choosingPullRepository}
  <dialog aria-labelledby="pull-repository-title" {@attach dialog => dialog.showModal()}
    onclose={() => { choosingPullRepository = null; }}
    class="m-auto box-border w-[27rem] max-w-[calc(100%-2rem)] rounded-2xl border border-divider bg-surface p-6 text-foreground backdrop:bg-black/25 backdrop:backdrop-blur-sm">
    <h2 id="pull-repository-title" class="m-0 mb-2 text-[17px] tracking-tight">Choose a repository for pull requests</h2>
    <PullRepositoryPicker repositories={pullRepositories(project)} disabled={busy} onselect={name => {
      void run(() => showCheckoutPulls(project, name));
      choosingPullRepository = null;
    }} />
    <div class="mt-2 flex justify-end">
      <Button onclick={() => { choosingPullRepository = null; }}>Cancel</Button>
    </div>
  </dialog>
{/if}
{#if showShortcuts}
  <dialog aria-label="Keyboard shortcuts" bind:this={shortcutDialog} onclose={() => { showShortcuts = false; }}
    class="m-auto w-80 rounded-2xl border border-divider bg-surface p-6 text-foreground backdrop:bg-black/25 backdrop:backdrop-blur-sm">
    <header class="mb-3 flex items-center justify-between">
      <h2 class="m-0 text-[17px] tracking-tight">Keyboard shortcuts</h2>
      <Button variant="quiet" aria-label="Close shortcuts" onclick={() => shortcutDialog?.close()}>
        <Icon icon={x} class="ui-icon" aria-hidden="true" />
      </Button>
    </header>
    {#each shortcuts as [label, key] (key)}
      <div class="flex items-center justify-between border-bs border-divider py-2">
        {label} <kbd class="min-w-4 rounded-md border border-divider bg-field px-1.5 py-0.5 text-center">{key}</kbd>
      </div>
    {/each}
  </dialog>
{/if}
{#if addProjectDialog}
  <ProjectAddDialog mode={addProjectDialog} account={githubConnection.account} {checkoutLabel}
    {projectForRepository} {checkoutForRepository} onadd={addGitHubProject} onclone={registration => void run(() => openRegistration(registration))}
    onclose={() => void closeAddProject()} onsettings={() => { void closeAddProject(); openSettings("github"); }}
    onexpired={() => githubConnection.expire()} />
{/if}
{#key settingsDialog}
{#if settingsDialog}
  <CategorySettings projects={checkoutProjects} {drafts} onshortcuts={() => { showShortcuts = true; }} initialSection={settingsDialog.section}
    onback={closeSettings} onclosed={() => settingsDialog = null} onsaved={refreshReviewSettings}
    onsavefetchinterval={saveGitFetchInterval}>
    {#snippet github()}
      {#snippet accountHeading()}
        <div class="flex min-w-0 items-center gap-[13px] @max-[490px]/account:gap-2" role="status">
          <span class="grid size-[48px] shrink-0 place-items-center rounded-full bg-group
            @max-[490px]/account:size-[37px] @max-[490px]/account:[&>svg]:size-[22px]">
            <Icon icon={githubIcon} width="26" aria-hidden="true" />
          </span>
          <div class="min-w-0">
            <strong class="text-[15px] tracking-tight wrap-anywhere @max-[490px]/account:text-[13px]">
              {#if githubConnection.account}
                <span class="sr-only">Connected as </span>@{githubConnection.account.login}
              {:else}
                Connect GitHub
              {/if}
            </strong>
            <p class="m-0 mt-[3px] text-muted @max-[490px]/account:text-[12px]">
              {#if githubConnection.account}
                {githubConnection.account.privateRepositories ? "Public and private repositories" : "Public repositories"}
              {:else}
                You can review public pull requests without signing in. Connect GitHub to sync viewed marks.
              {/if}
            </p>
          </div>
        </div>
      {/snippet}
      {#if githubConnection.device}
        <p class="m-0 text-muted">Enter this code in your browser and authorize Diffest as the account you want to use.</p>
        <p class="my-2 font-mono font-semibold" aria-label="GitHub device code">{githubConnection.device.userCode}</p>
        <div class="flex flex-wrap gap-2">
          <Button onclick={() => void githubConnection.openBrowser()}>Open browser</Button>
          <Button variant="text" onclick={() => void githubConnection.cancel()}>Cancel</Button>
        </div>
      {:else if githubConnection.action}
        <p class="m-0 text-muted" role="status">
          {githubConnection.action === "signingOut" ? "Signing out…" : "Connecting to GitHub…"}
        </p>
      {:else if githubConnection.account}
        <div class="@container/account mt-[15px]">
          <div class="flex items-center justify-between gap-[13px] @max-[490px]/account:grid @max-[490px]/account:justify-normal
            @max-[490px]/account:gap-2">
            {@render accountHeading()}
            <div class="flex shrink-0 flex-wrap items-center justify-between gap-[13px] @max-[490px]/account:gap-2">
              <Button onclick={() => void githubConnection.connect(githubConnection.account?.privateRepositories)}>Switch account</Button>
              <Button variant="text" class="min-h-[32px] px-[8px]" onclick={() => void githubConnection.disconnect()}>Sign out</Button>
            </div>
          </div>
          {#if !githubConnection.account.privateRepositories}
            <div class="mt-[13px] flex items-center justify-between gap-2 border-bs border-divider pt-[12px] @max-[490px]/account:mt-[10px]">
              <span class="text-[13px] font-semibold @max-[490px]/account:hidden">Repository access</span>
              <Button variant="text" class="min-h-[32px] px-[8px]" onclick={() => void githubConnection.connect(true)}>
                Enable private repository access
              </Button>
            </div>
          {/if}
        </div>
        <p class="mt-[24px] border-bs border-divider pt-[14px] text-muted">
          This account applies to all projects. Viewed marks sync with GitHub when permitted.
        </p>
      {:else}
        <div class="mt-[15px] mb-[20px]">{@render accountHeading()}</div>
        <label class="mb-3 flex items-start gap-2">
          <span class="ui-checkbox-control">
            <input class="ui-checkbox" type="checkbox" bind:checked={includePrivateRepositories} />
            <Icon icon={check} class="ui-checkbox-check" aria-hidden="true" />
          </span>
          <span>Include private repositories
            <small class="block text-muted">GitHub requests read and write access to repositories your account can access.</small>
          </span>
        </label>
        <Button variant="primary" onclick={() => void githubConnection.connect(includePrivateRepositories)}>Connect GitHub</Button>
      {/if}
      {#if githubConnection.error}<p class="mb-0 mt-2 wrap-anywhere text-removed-ink" role="alert">{githubConnection.error}</p>{/if}
    {/snippet}
    {#snippet about()}
      <AboutSettings update={appUpdate} status={updateInfo} disabled={updateDisabled} onupdate={applyAppUpdate} />
    {/snippet}
  </CategorySettings>
{/if}
{/key}
