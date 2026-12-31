<script module lang="ts">
export type PullRefreshStatus = "available" | "refreshing" | null;
</script>

<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { DiffLayout, GitHubRemote } from "./revisions.js";
import type { Sidebar } from "./sidebar.svelte.js";
import type { Theme } from "./theme.js";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import arrowRight from "@iconify-icons/lucide/arrow-right";
import externalLink from "@iconify-icons/lucide/external-link";
import gitMerge from "@iconify-icons/lucide/git-merge";
import gitPullRequest from "@iconify-icons/lucide/git-pull-request";
import gitPullRequestClosed from "@iconify-icons/lucide/git-pull-request-closed";
import gitPullRequestDraft from "@iconify-icons/lucide/git-pull-request-draft";
import loaderCircle from "@iconify-icons/lucide/loader-circle";
import { Channel, Resource, invoke } from "@tauri-apps/api/core";
import { type Snippet, onMount, tick, untrack } from "svelte";
import { type Categorization, type FileCategory, type FileSidebarLayout, groupFiles } from "./category-settings.js";
import { reviewFileOrder, samePaths } from "./file-hierarchy.js";
import GitHubAvatar from "./github-avatar.svelte";
import { githubMarkdownImages } from "./github-markdown-images.js";
import { githubMarkdownReferences } from "./github-markdown-references.js";
import { savePull, saveSnapshot, savedPull, savedSnapshot } from "./github-review-session.js";
import {
  type ViewedChange, claimLocalViewed, clearLocalViewed, pendingViewed, saveLocalViewed, serializeViewedWrites,
} from "./github-viewed-storage.js";
import {
  type GitHubAccount, type GitHubProject, type GitHubPull, type GitHubPullCatalog,
  type GitHubPullOverview, type GitHubPullUpdate, type GitHubReview, type GitHubRevision, type GitHubViewedState,
  githubError, githubOrganizationApprovalRequired, githubPrivateAccessRequired,
  githubSessionExpired, githubViewedUnavailable, sameGitHubRevision,
} from "./github.js";
import MarkdownDocument from "./markdown-document.svelte";
import { parseGitHubReviewPatch } from "./patch.js";
import PullRepositoryPicker from "./pull-repository-picker.svelte";
import ReviewFiles from "./review-files.svelte";
import ReviewStream from "./review-stream.svelte";
import ReviewTotals from "./review-totals.svelte";
import { selectionIndex } from "./selection-index.js";
import Button from "./ui/button.svelte";
import Picker, { type Choice } from "./ui/picker.svelte";
import WorkspaceSidebar from "./workspace-sidebar.svelte";

interface Properties {
  project: GitHubProject;
  account: GitHubAccount | null;
  connectionExpired: boolean;
  pullCatalogs: Map<string, GitHubPullCatalog>;
  repositories: GitHubRemote[];
  onrepository(name: string): void;
  onrefreshstatus(status: PullRefreshStatus): void;
  onsettings(): void;
  active: boolean;
  sidebar: Sidebar;
  visible: boolean;
  filesWidth: number;
  fileSidebarLayout: FileSidebarLayout;
  mainCheckout: string | null;
  checkout: string;
  categoryVersion: number;
  layout: DiffLayout;
  theme: Theme;
  resize: Snippet;
  reviewTabs?: Snippet;
  onexpired(): void;
}

interface ReviewScrollPosition {
  index: number;
  offset: number;
  collapsed: boolean | null;
}

const {
  project, account, connectionExpired, pullCatalogs, repositories, onrepository, onsettings, active, sidebar, visible,
  filesWidth, fileSidebarLayout, mainCheckout, checkout, categoryVersion, layout, theme,
  resize, reviewTabs, onrefreshstatus, onexpired,
}: Properties = $props();

let number = $state<number | null>(null);
let catalog = $state.raw<GitHubPullCatalog | null>(null);
let searchCatalog = $state.raw<GitHubPullCatalog | null>(null);
let pullQuery = $state("");
let searchTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
const pickerCatalog = $derived(pullQuery ? searchCatalog ?? catalog : catalog);
const moreCatalog = $derived(pullQuery ? searchCatalog : catalog);
const hasMorePulls = $derived(Boolean(moreCatalog?.nextRequestedPage || moreCatalog?.nextPage));
let review = $state.raw<GitHubReview | null>(null);
let discovered = $state.raw<GitHubReview["files"]>([]);
let writeDenied = $state<"organization" | "repository" | null>(null);
let readApprovalRequired = $state(false);
let privateAccessDenied = $state(false);
const lacksPrivateScope = $derived(!project.repository.public && !account?.privateRepositories);
const needsPrivateAccess = $derived(privateAccessDenied || lacksPrivateScope);
let viewedPaths = $state.raw<string[]>([]);
let viewedSyncAvailable = $state(false);
let localViewed = $state.raw(new Map<string, boolean>());
let loadingPulls = $state(false);
let loadingReview = $state(false);
let writing = $state(false);
let retryingViewed = $state(false);
const syncingViewedMarks = $derived(writing || retryingViewed);
let outdated = $state(false);
let restoringRevision = $state.raw<GitHubRevision | null>(null);
let needsLatest = $state(false);
const panels = ["overview", "diff"] as const;
const pullStates = {
  open: {
    label: "Open",
    icon : gitPullRequest,
    ink  : "text-added-ink",
    fill : "bg-added",
  },
  draft: {
    label: "Draft",
    icon : gitPullRequestDraft,
    ink  : "text-muted",
    fill : "bg-group",
  },
  closed: {
    label: "Closed",
    icon : gitPullRequestClosed,
    ink  : "text-removed-ink",
    fill : "bg-removed",
  },
  merged: {
    label: "Merged",
    icon : gitMerge,
    ink  : "text-merged-ink",
    fill : "bg-merged",
  },
};
let panel = $state<(typeof panels)[number]>("overview");
let openedDiff = $state(false);
let overview = $state.raw<GitHubPullOverview | null>(null);
let panelTabs = $state<HTMLDivElement>();
const currentOverview = $derived(overview ?? review);
const repositoryOwner = $derived(project.repository.fullName.split("/")[0]);
const headBranchLabel = $derived.by(() => {
  const branch = currentOverview?.headBranch;
  const prefix = `${ repositoryOwner.toLowerCase() }:`;
  return branch?.toLowerCase().startsWith(prefix) ? branch.slice(prefix.length) : branch;
});
const description = $derived(currentOverview?.description);
const descriptionHtml = $derived(currentOverview?.descriptionHtml);
const resolveOverviewImage = $derived(githubMarkdownImages(descriptionHtml));
const findOverviewReferences = $derived(githubMarkdownReferences(project.repository.fullName, descriptionHtml));
const reviewUrl = $derived(`https://github.com/${ project.repository.fullName }/pull/${ review?.number ?? "" }`);
const pickerSelection = $derived.by(() => {
  if (!currentOverview) return;
  const { number: prNumber, title, state } = currentOverview;
  const suffix = state === "merged" ? " · Merged" : state === "closed" ? " · Closed" : "";
  return `#${ prNumber } ${ title }${ suffix }`;
});
let pickerError = $state("");
let reviewError = $state("");
let syncError = $state("");
let viewedSyncError = $state("");
let viewedStorageError = $state("");
const viewedAccessBlocked = $derived(Boolean(writeDenied || readApprovalRequired || needsPrivateAccess));
const showViewedSyncError = $derived(viewedSyncError && !outdated && !viewedAccessBlocked);
let stream = $state<ReturnType<typeof ReviewStream>>();
let retainedScroll = $state.raw<ReviewScrollPosition | null>(null);
let selected = $state(0);
let listRequest = 0;
let catalogLoadedAt: number | null = null;
let reviewRequest = 0;
let previousRevision: GitHubRevision | null = null;
let viewEpoch = 0;
let syncingEpoch: number | null = null;
let disposed = false;
let lastPublicCheck: number | null = null;
let preserveLayoutOnSync = false;
let previousAccount: GitHubAccount | null | "initial" = "initial";

const keepAliveMs = 45_000;
const searchDelayMs = 350;
const catalogFreshnessMs = 60_000;
const publicCheckInterval = 2 * catalogFreshnessMs;
const scope = $derived({
  accountId : account?.id ?? null,
  repository: project.repository,
});
const snapshotMarks = $derived({
  viewedBy: scope.accountId,
  viewed  : viewedPaths,
});
const catalogKey = $derived(`${ scope.repository.id }/${ scope.accountId ?? "public" }`);
function pullChoice(pull: GitHubPull): Choice {
  return {
    value: pull.number.toString(),
    label: `#${ pull.number } ${ pull.title }`,
    searchText: pull.title,
    ...pull.draft && { hint: "Draft" },
  };
}
function matchesPull(choice: Choice, query: string): boolean {
  const digits = /^#?(\d+)$/u.exec(query)?.[1];
  if (digits) return Number(choice.value) === Number(digits);
  return choice.searchText?.toLowerCase().includes(query) ?? false;
}
const pullGroups = $derived.by(() => {
  const list = pickerCatalog;
  if (!list) return [];
  if (list.requested === null) {
    const group = {
      label  : "Open pull requests",
      choices: list.pulls.map(pullChoice),
    };
    return [group];
  }

  const numbers = new Set(list.requested);
  return [
    {
      label: "Review requested",
      choices: list.pulls.filter(item => numbers.has(item.number)).map(pullChoice),
    },
    {
      label: "Other open PRs",
      choices: list.pulls.filter(item => !numbers.has(item.number)).map(pullChoice),
    },
  ].filter(group => group.choices.length);
});
const files = $derived(review?.files ?? discovered);
const paths = $derived(files.map(file => file.path));
const viewed = $derived.by(() => {
  const viewedPathSet = new Set(viewedPaths);
  for (const [path, checked] of localViewed) {
    if (checked) viewedPathSet.add(path);
    else viewedPathSet.delete(path);
  }
  const viewedIndices = new Set<number>();
  for (const [index, path] of paths.entries()) {
    if (!viewedPathSet.has(path)) continue;
    viewedIndices.add(index);
  }

  return viewedIndices;
});
let categorized = $state.raw<{
  paths: string[];
  checkout: string | null;
  categories: FileCategory[];
} | null>(null);
const categories = $derived(categorized?.checkout === mainCheckout && samePaths(categorized.paths, paths)
  ? categorized.categories
  : []);
const groups = $derived(groupFiles(paths, categories));
const order = $derived(reviewFileOrder(paths, groups, fileSidebarLayout));
const unavailableCount = $derived(Math.max(0, (review?.changedFiles ?? 0) - files.length));
const lineTotals = $derived({
  added  : review?.additions ?? files.reduce((total, file) => total + file.additions, 0),
  removed: review?.deletions ?? files.reduce((total, file) => total + file.deletions, 0),
});
const progress = $derived.by(() => {
  if (!review) return discovered.length > 0 ? "Indexing changes…" : "";
  if (unavailableCount) {
    const label = unavailableCount === 1 ? "file" : "files";
    return `${ viewed.size } of ${ files.length } available files viewed · ${ unavailableCount } ${ label } unavailable`;
  }

  return files.length > 0 && viewed.size === files.length ? "All files viewed" : `${ viewed.size } of ${ files.length } viewed`;
});

$effect(() => {
  const filePaths = paths;
  const settings = {
    checkout: mainCheckout,
    version : categoryVersion,
  };
  if (filePaths.length === 0) return;

  let current = true;
  void invoke<Categorization>("read_category_settings", {
    mainCheckout: settings.checkout,
    paths       : filePaths,
  }).then((result) => {
    if (current && settings.version === categoryVersion) {
      categorized = {
        paths     : filePaths,
        checkout  : settings.checkout,
        categories: result.categories,
      };
    }
  })
    .catch(() => {
      if (current) categorized = null;
    });
  return () => {
    current = false;
  };
});

// GitHub can return a text patch for an image path, such as a Git LFS pointer change.
const patches = $derived(files.map(parseGitHubReviewPatch));
const missing = $derived(files.filter((file, index) => patches[index].omittedChanges));
const reviewKey = $derived(review ? `${ review.id }/${ review.revision.base }/${ review.revision.head }` : "");

function failure(error: unknown): string {
  if (githubSessionExpired(error)) onexpired();
  if (githubPrivateAccessRequired(error)) privateAccessDenied = true;
  return githubError(error);
}

async function loadPulls(append = false): Promise<void> {
  if (loadingPulls || needsPrivateAccess) return;
  globalThis.clearTimeout(searchTimer);
  const query = pullQuery;
  const previous = query ? searchCatalog : catalog;
  const requestedPage = append ? previous?.nextRequestedPage ?? null : 1;
  const page = append ? previous?.nextPage ?? null : 1;
  if (page === null && requestedPage === null) return;

  const request = ++listRequest;
  const key = catalogKey;
  loadingPulls = true;
  pickerError = "";
  try {
    let list = await invoke<GitHubPullCatalog>("github_pulls", {
      ...scope,
      page,
      requestedPage,
      query,
    });
    if (disposed || request !== listRequest || key !== catalogKey) return;
    if (append && previous) {
      const pulls = new Map(previous.pulls.map(pull => [pull.number, pull]));
      for (const pull of list.pulls) pulls.set(pull.number, pull);
      const requested = previous.requested === null && list.requested === null
        ? null
        : [...new Set([...previous.requested ?? [], ...list.requested ?? []])];
      list = {
        pulls            : [...pulls.values()],
        requested,
        nextPage         : page === null ? previous.nextPage : list.nextPage,
        nextRequestedPage: list.nextRequestedPage,
      };
    } else if (list.pulls.length === 1 && catalog?.requested?.includes(Number(query.replace(/^#/u, "")))) {
      list = {
        ...list,
        requested: catalog.requested,
      };
    }

    if (query) {
      searchCatalog = list;
    } else {
      catalog = list;
      if (!append) {
        pullCatalogs.set(key, list);
        catalogLoadedAt = Date.now();
      }
    }
  } catch (error) {
    if (!disposed && request === listRequest) pickerError = failure(error);
  } finally {
    if (!disposed && request === listRequest) loadingPulls = false;
  }
}

function loadStalePulls(): void {
  if (catalogLoadedAt === null || Date.now() - catalogLoadedAt >= catalogFreshnessMs) void loadPulls();
}

function setPullQuery(query: string): void {
  if (query === pullQuery) return;
  listRequest++;
  globalThis.clearTimeout(searchTimer);
  loadingPulls = false;
  pickerError = "";
  pullQuery = query;
  searchCatalog = null;
  if (query) searchTimer = globalThis.setTimeout(() => void loadPulls(), searchDelayMs);
  else if (!catalog && !disposed) loadStalePulls();
}

function updateViewedPaths(latest: string[] | null, fallback: string[] = []): void {
  // A missing list means sync is unavailable. Only an empty list confirms zero viewed files.
  viewedSyncAvailable = latest !== null;
  viewedPaths = latest ?? fallback;
}

function matchingSnapshot(current: GitHubReview): GitHubReview | null {
  const snapshot = savedSnapshot(project, scope.accountId);
  if (snapshot?.id !== current.id || !sameGitHubRevision(snapshot.revision, current.revision)) return null;
  return snapshot;
}

function applyViewed(current: GitHubReview, latest: GitHubViewedState, checked = true): void {
  // A probe without access can echo the pinned revision. Keep an update notice until Refresh.
  const changed = !sameGitHubRevision(current.revision, latest.revision);
  if (changed || checked) outdated = changed;
  if (!outdated) {
    if (preserveLayoutOnSync) stream?.keepViewedLayout();
    preserveLayoutOnSync = false;
    const previous = viewedPaths;
    updateViewedPaths(latest.viewed, previous);
    if (!samePaths(previous, viewedPaths)) {
      // Reuse exported pages. A pending export will pick up these marks when it finishes.
      const snapshot = current.pageResource == null ? current : matchingSnapshot(current);
      if (snapshot) saveSnapshot(project, snapshot, snapshotMarks);
    }
  }
}

function setViewed(current: GitHubReview, change: ViewedChange): Promise<GitHubViewedState> {
  return invoke<GitHubViewedState>("github_set_viewed", {
    ...scope,
    number  : current.number,
    revision: current.revision,
    ...change,
  });
}

function loadLocalMarks(): void {
  viewedStorageError = "";
  try {
    localViewed = pendingViewed(reviewKey, scope.accountId);
  } catch {
    localViewed = new Map();
    viewedStorageError = "Could not read the viewed marks saved on this device.";
  }
}

function updateViewedStorage(update: () => void): void {
  try {
    update();
  } catch {
    viewedStorageError = "Could not save the viewed marks on this device.";
  }
}

function recordViewedDenial(error: unknown): boolean {
  if (githubOrganizationApprovalRequired(error)) {
    writeDenied = "organization";
    return true;
  }
  const needsPrivate = githubPrivateAccessRequired(error);
  if (!needsPrivate && !githubViewedUnavailable(error)) return false;
  privateAccessDenied ||= needsPrivate;
  writeDenied = "repository";
  return true;
}

function reportViewedReadError(error: unknown): void {
  if (localViewed.size > 0 && viewedSyncAvailable && !viewedAccessBlocked) {
    viewedSyncError = failure(error);
    syncError = "";
    return;
  }
  syncError = failure(error);
}

async function syncLocalViewed(current: GitHubReview, epoch: number): Promise<void> {
  const { accountId } = scope;
  if (accountId === null || !viewedSyncAvailable || outdated || localViewed.size === 0 || writing || !visible) return;

  const key = reviewKey;
  writing = true;
  try {
    await serializeViewedWrites(key, accountId, async () => {
      if (disposed || epoch !== viewEpoch) return;
      updateViewedStorage(() => {
        claimLocalViewed(key, accountId);
        localViewed = new Map([...pendingViewed(key, accountId), ...localViewed]);
      });
      for (let next = localViewed.values().next(); !next.done; next = localViewed.values().next()) {
        const checked = next.value;
        const batch = [...localViewed].filter(([, value]) => value === checked).map(([path]) => path);
        // eslint-disable-next-line no-await-in-loop -- Each write confirms the revision and marks for the next batch.
        const latest = await setViewed(current, {
          paths : batch,
          viewed: checked,
        });
        if (disposed || epoch !== viewEpoch) return;
        applyViewed(current, latest);
        if (outdated || latest.viewed === null) return;

        const remote = new Set(latest.viewed);
        const confirmed = batch.filter(path => remote.has(path) === checked);

        // A later click can change the same path while the request is in flight.
        updateViewedStorage(() => clearLocalViewed(key, accountId, {
          paths : confirmed,
          viewed: checked,
        }));
        writeDenied = null;
        const completed = confirmed.filter(path => localViewed.get(path) === checked);
        const remaining = new Map(localViewed);
        for (const path of completed) remaining.delete(path);
        localViewed = remaining;
        if (confirmed.length !== batch.length) {
          viewedSyncError = "GitHub did not confirm all viewed marks.";
          return;
        }
      }
      viewedSyncError = "";
    });
  } catch (error) {
    if (disposed || epoch !== viewEpoch) return;
    if (recordViewedDenial(error)) return;
    if (githubSessionExpired(error)) {
      onexpired();
      return;
    }
    viewedSyncError = failure(error);
  } finally {
    if (!disposed && epoch === viewEpoch) writing = false;
  }
}

async function syncViewed(retry = false): Promise<void> {
  const current = review;
  if (!retry && syncingEpoch === viewEpoch) return;
  if (!current || needsPrivateAccess || syncingViewedMarks
    || loadingReview || !visible || globalThis.document.hidden) return;

  const now = Date.now();
  const checkPublic = project.repository.public
    && (lastPublicCheck === null || now - lastPublicCheck >= publicCheckInterval);
  if (!account && !checkPublic) return;
  if (checkPublic) lastPublicCheck = now;

  const epoch = retry ? ++viewEpoch : viewEpoch;
  syncingEpoch = epoch;
  if (retry) retryingViewed = true;
  try {
    const parameters = {
      ...scope,
      number  : current.number,
      revision: current.revision,
      ...checkPublic && { checkPublic },
    };
    let latest = await invoke<GitHubPullUpdate>("github_viewed", parameters);
    if (disposed || epoch !== viewEpoch) return;

    // A single report of the previous revision can be stale. Confirm a possible force-push.
    if (!outdated && previousRevision && sameGitHubRevision(previousRevision, latest.revision)) {
      if (latest.sessionExpired && account) {
        // Let the account change trigger a fresh public check without the expired session.
        lastPublicCheck = null;
        onexpired();
        return;
      }
      latest = await invoke<GitHubPullUpdate>("github_viewed", parameters);
      if (disposed || epoch !== viewEpoch) return;
    }

    readApprovalRequired = githubOrganizationApprovalRequired(latest.syncError);
    syncError = "";
    if (latest.syncError && !readApprovalRequired) reportViewedReadError(latest.syncError);
    if (latest.overview?.number === current.number) overview = latest.overview;
    applyViewed(current, latest, checkPublic || latest.viewed !== null || latest.revisionChecked === true);
    if (latest.sessionExpired && account) {
      onexpired();
      return;
    }
    if (!latest.syncError && (retry || !viewedSyncError || writeDenied)) await syncLocalViewed(current, epoch);
  } catch (error) {
    if (!disposed && epoch === viewEpoch) reportViewedReadError(error);
  } finally {
    if (syncingEpoch === epoch) syncingEpoch = null;
    if (retry && !disposed && epoch === viewEpoch) retryingViewed = false;
  }
}

function attachPages(index: Pick<GitHubReview, "files" | "pageResource">): void {
  if (index.pageResource == null) return;
  for (const file of index.files) {
    if (!file.pages) continue;
    file.pages.resource = index.pageResource;
  }
}

function releasePages(current: GitHubReview | null): void {
  if (current?.pageResource != null) void new Resource(current.pageResource).close();
}

async function jumpToFile(index: number): Promise<void> {
  sidebar.dismiss();
  selected = index;
  openedDiff = true;
  panel = "diff";
  await tick();
  stream?.jumpTo(index);
}

async function openPull(next: number, expected: GitHubRevision | null = null, loadMissing = false): Promise<void> {
  if (needsPrivateAccess) return;
  restoringRevision = expected;
  needsLatest = false;
  if (number !== next) {
    overview = null;
    panel = "overview";
    openedDiff = false;
    releasePages(review);
    review = null;
    updateViewedPaths(null);
    localViewed = new Map();
    outdated = false;
    readApprovalRequired = false;
    writeDenied = null;
  }
  number = next;
  const request = ++reviewRequest;
  discovered = [];
  const openingAccount = account;
  viewEpoch++;
  loadingReview = true;
  writing = false;
  retryingViewed = false;
  viewedSyncError = "";
  viewedStorageError = "";
  reviewError = "";
  syncError = "";
  try {
    const response = await invoke<GitHubReview & Pick<GitHubPullUpdate, "syncError">>("github_open_pull", {
      ...scope,
      checkout,
      number: next,
      loadMissing: loadMissing ? expected : null,
      onPaths: new Channel<Pick<GitHubReview, "files" | "pageResource">>((index) => {
        if (disposed || request !== reviewRequest || review || !loadingReview || expected) return;
        attachPages(index);
        discovered = index.files;
      }),
    });
    const { syncError: viewedError, ...opened } = response;
    if (disposed || request !== reviewRequest) {
      releasePages(opened);
      return;
    }
    if (expected && !sameGitHubRevision(expected, opened.revision)) {
      releasePages(opened);
      needsLatest = true;
      return;
    }

    restoringRevision = null;
    const sameReview = review?.id === opened.id && sameGitHubRevision(review.revision, opened.revision);
    const pending = panel === "diff" ? discovered[selected]?.path : null;
    if (!sameReview) {
      previousRevision = review?.revision ?? null;
      selected = 0;
    }
    releasePages(review);
    attachPages(opened);
    review = opened;
    overview = opened;
    const sameSession = account === openingAccount;
    const keepMarks = sameReview && account?.id === openingAccount?.id;
    writeDenied = null;
    readApprovalRequired = sameSession && githubOrganizationApprovalRequired(viewedError);
    updateViewedPaths(sameSession ? opened.viewed : null, keepMarks ? viewedPaths : []);
    if (sameSession && account && opened.sessionExpired) onexpired();
    lastPublicCheck = Date.now();
    localViewed = new Map();
    outdated = false;
    void savePull(project, opened, () => {
      if (disposed || review !== opened || account !== openingAccount) return null;
      return snapshotMarks;
    });
    loadLocalMarks();
    if (pending) {
      const index = opened.files.findIndex(file => file.path === pending);
      if (index !== -1) await jumpToFile(index);
    }
  } catch (error) {
    if (disposed || request !== reviewRequest) return;
    if (account !== openingAccount) {
      void openPull(next, expected);
      return;
    }
    reviewError = failure(error);
  } finally {
    if (!disposed && request === reviewRequest) {
      loadingReview = false;
      discovered = [];
    }
  }
  if (!disposed && request === reviewRequest) {
    const accountChanged = account !== openingAccount;
    const marksToSync = viewedSyncAvailable && localViewed.size > 0;
    if (accountChanged || marksToSync) void syncViewed();
  }
}

function movePanel(event: KeyboardEvent, index: number): void {
  if (event.key === "ArrowUp" || event.key === "ArrowDown") return;
  const next = selectionIndex(event, index, panels.length);
  const target = next === null ? null : panels[next];
  if (!target) return;
  panel = target;
  panelTabs?.querySelector<HTMLButtonElement>(`#pr-${ target }-tab`)?.focus();
}

function retryViewed(): void {
  if (syncingViewedMarks || loadingReview) return;
  if (review && viewedSyncAvailable && !viewedAccessBlocked && viewedSyncError) {
    // Discard older reads so their snapshots cannot replace the outcome of this retry.
    void syncLocalViewed(review, ++viewEpoch);
    return;
  }
  void syncViewed(true);
}

function mark(fileIndices: number[], checked: boolean): void {
  if (!review || loadingReview || outdated) return;
  syncError = "";
  const changed = fileIndices.map(index => paths[index]);
  const pending = new Map(localViewed);
  for (const path of changed) pending.set(path, checked);
  localViewed = pending;
  updateViewedStorage(() => saveLocalViewed(reviewKey, scope.accountId, {
    paths : changed,
    viewed: checked,
  }));
  if (viewedSyncError || viewedAccessBlocked || syncingEpoch === viewEpoch) return;
  void syncLocalViewed(review, viewEpoch);
}

function restorePull(): void {
  if (needsPrivateAccess) return;
  const saved = savedPull(project);
  const requested = project.number ?? saved?.number;
  if (typeof requested === "number") {
    const expected = saved?.number === requested ? saved.revision : null;
    const snapshot = expected ? savedSnapshot(project, scope.accountId) : null;
    if (snapshot?.number === requested && expected && sameGitHubRevision(snapshot.revision, expected)) {
      number = requested;
      review = snapshot;
      overview = snapshot;
      updateViewedPaths(null, snapshot.viewed ?? []);
      loadLocalMarks();
      void syncViewed();
    } else {
      void openPull(requested, expected);
    }
  }
}

async function restoreAuthorizedPull(current: GitHubAccount | null): Promise<void> {
  await loadPulls();
  const canRestore = !disposed && current === account && catalog && !pickerError && !review && !loadingReview;
  if (canRestore) restorePull();
}

$effect(() => {
  const current = account;
  untrack(() => {
    if (previousAccount !== "initial" && current !== previousAccount) {
      stream?.keepViewedLayout();
      preserveLayoutOnSync = true;
      viewEpoch++;
      listRequest++;
      loadingPulls = false;
      searchCatalog = null;
      globalThis.clearTimeout(searchTimer);
      catalog &&= {
        ...catalog,
        requested: null,
        nextRequestedPage: null,
      };
      catalogLoadedAt = null;
      writing = false;
      retryingViewed = false;
      const sameAccount = current?.id === previousAccount?.id;
      const saved = !sameAccount && current && review && project.repository.public ? matchingSnapshot(review) : null;
      updateViewedPaths(null, sameAccount ? viewedPaths : saved?.viewed ?? []);
      writeDenied = null;
      readApprovalRequired = false;
      privateAccessDenied = false;
      viewedSyncError = "";
      syncError = "";
      if (review) loadLocalMarks();
      const restorePrivate = !review && !project.repository.public && !needsPrivateAccess;
      if (visible && !restorePrivate) loadStalePulls();
      if (restorePrivate) void restoreAuthorizedPull(current);
      void syncViewed();
    }
    previousAccount = current;
  });
});

$effect.pre(() => {
  if (!active) {
    untrack(() => {
      if (stream) {
        const index = selected;
        retainedScroll = {
          index,
          ...stream.filePosition(index),
        };
      }
    });
  }
});

$effect(() => {
  const current = stream;
  const position = retainedScroll;
  if (!active || !current || !position) return;

  void tick().then(async () => {
    if (stream !== current || !active) return;
    retainedScroll = null;
    await current.restorePosition(position.index, position.offset, position.collapsed);
  });
});

$effect(() => {
  if (!active) return;

  untrack(() => {
    catalog ??= pullCatalogs.get(catalogKey) ?? null;
    if (visible) void loadPulls();
  });
});

$effect(() => {
  if (active && panel === "diff") openedDiff = true;
});

$effect(() => {
  if (!visible) return;

  untrack(() => {
    if (catalogLoadedAt === null) loadStalePulls();
    void syncViewed();
  });
});

onMount(() => {
  restorePull();
  const timer = globalThis.setInterval(() => void syncViewed(), keepAliveMs);
  return () => {
    disposed = true;
    releasePages(review);
    globalThis.clearInterval(timer);
    globalThis.clearTimeout(searchTimer);
  };
});

// Track the live review here so a hot reload replaces the toolbar's subscription too.
$effect(() => {
  if (!active || !review || !outdated) onrefreshstatus(null);
  else onrefreshstatus(loadingReview ? "refreshing" : "available");
});

export function fileShortcut(key: "j" | "k" | "v"): void {
  if (panel === "diff") stream?.fileShortcut(key, selected);
}

export async function refresh(): Promise<void> {
  if (!outdated || !review || loadingReview || writing) return;
  await openPull(review.number);
}
</script>

{#snippet pullPicker()}
  {#if !reviewTabs}<h2 class="m-0 border-be border-divider pb-1 text-[0.9rem]">PRs</h2>{/if}
  {#if repositories.length > 1}
    <PullRepositoryPicker {repositories} selected={project.repository.fullName}
      disabled={writing || loadingReview || needsPrivateAccess} onselect={onrepository} />
  {/if}
  <Picker id="pull-request-picker" label="Open pull requests" value={number?.toString() ?? ""} groups={pullGroups}
    placeholder="Select a pull request" minMenuWidth={224} disabled={writing || needsPrivateAccess}
    displayValue={pickerSelection}
    keepOpenOn="[data-pr-center]"
    onopen={loadStalePulls} reload={{ label: "Reload pull requests", loading: loadingPulls, run: () => void loadPulls() }}
    loadMore={hasMorePulls ? () => void loadPulls(true) : undefined}
    search={{
      label: "Title or number",
      emptyMessage: pullQuery && !searchCatalog && !pickerError ? "Searching pull requests…" : "No matching open pull requests",
      matches: matchesPull,
      onquery: setPullQuery,
    }} onselect={value => {
      const next = Number(value);
      if (number !== next || !review) void openPull(next);
    }}>
    {#snippet icon()}<Icon icon={gitPullRequest} class="ui-icon text-muted" aria-hidden="true" />{/snippet}
  </Picker>
  {#if reviewTabs && repositories.length <= 1}
    <span class="truncate text-[12px] text-muted" title={project.repository.fullName}>{project.repository.fullName}</span>
  {/if}
  {#if pickerError}
    <p class="m-0 text-[0.85rem] wrap-anywhere text-removed-ink" role="alert">{pickerError}</p>
  {:else if loadingPulls && !catalog}
    <p class="m-0 text-[0.85rem] text-muted" role="status">Loading pull requests…</p>
  {:else if catalog && !catalog.pulls.length}
    <p class="m-0 text-[0.85rem] text-muted" role="status">No open pull requests.</p>
  {:else if catalog?.requested === null && !project.repository.public}
    <p class="m-0 text-[0.85rem] text-muted" role="status">Review requests unavailable.</p>
  {/if}
{/snippet}

<svelte:window onfocus={() => void syncViewed()} />
<svelte:document onvisibilitychange={() => void syncViewed()} />

{#if active && needsPrivateAccess && !review}
  <section class="p-5" aria-label="Private repository access">
    <h2 class="m-0 text-[1.1rem]">Private repository access required</h2>
    <p class="mb-3 mt-1 text-muted">Enable private repository access in GitHub Settings to open pull requests from this repository.</p>
    <Button variant="primary" onclick={onsettings}>Open GitHub Settings</Button>
  </section>
{:else if active}
<div class={[
  "grid min-h-0 min-w-0 flex-1 transition-[grid-template-columns] duration-260 ease-sidebar motion-reduce:transition-none",
  "has-[[data-resizing]]:transition-none",
  !sidebar.docked ? "grid-cols-[minmax(0,1fr)_0px]" : "grid-cols-[minmax(0,1fr)_var(--files-width)]",
]} style:--files-width={`${ filesWidth }px`}>
  <div class="@container/pull flex min-h-0 min-w-0 flex-col" data-pr-center>
    {#if review && currentOverview}
      {@const status = pullStates[currentOverview.state === "open" && currentOverview.draft ? "draft" : currentOverview.state]}
      <header class="box-border flex min-h-[44px] shrink-0 flex-wrap items-center gap-[8px] border-be border-divider px-[16px] py-[5.5px]
        @max-[465px]/pull:grid @max-[465px]/pull:grid-cols-[1fr_auto] @max-[465px]/pull:py-[10px]">
        <p class="m-0 flex flex-wrap items-center gap-2">
          <Icon icon={status.icon} class={["ui-icon", status.ink]} aria-hidden="true" />
          <strong>PR #{review.number}</strong>
          <span class={["rounded-full px-2 py-0.5 text-[11px] font-semibold", status.fill, status.ink]}>
            {status.label}
          </span>
        </p>
        <div class="ui-segmented @max-[465px]/pull:col-span-full" bind:this={panelTabs} role="tablist" aria-label="Pull request">
          {#each panels as tab, index (tab)}
            <Button variant="segment" id={`pr-${ tab }-tab`} role="tab" aria-controls={`pr-${ tab }-panel`}
              aria-selected={panel === tab} tabindex={panel === tab ? 0 : -1}
              onclick={() => { panel = tab; }} onkeydown={event => movePanel(event, index)}>
              {tab === "overview" ? "Overview" : "Diff"}
            </Button>
          {/each}
        </div>
        <a class="col-start-2 row-start-1 ms-auto inline-flex min-h-[32px] items-center gap-[4px] rounded-md px-[6px]
          text-[12px] font-medium text-foreground no-underline hover:bg-hover @max-[465px]/pull:px-0"
          href={reviewUrl}
          onclick={event => {
            event.preventDefault();
            void invoke("github_open_on_web", { repository: project.repository, number: review?.number })
              .catch((error: unknown) => { reviewError = failure(error); });
          }}>Open on GitHub<Icon icon={externalLink} class="ui-icon" aria-hidden="true" /></a>
      </header>
      <div id="pr-overview-panel" role="tabpanel" aria-labelledby="pr-overview-tab" tabindex="0"
        hidden={panel !== "overview"} class="min-h-0 overflow-auto overscroll-contain focus-visible:-outline-offset-2">
        <article class="mx-auto max-w-[53rem] px-[clamp(20px,5vw,68px)] py-8 @max-[465px]/pull:px-[24px] @max-[465px]/pull:py-[22px]">
          <h2 class="m-0 text-[24px] leading-tight tracking-tight wrap-anywhere">{currentOverview.title}</h2>
          <p class="mt-[12px] mb-[20px] flex flex-wrap items-center gap-[7px] text-[12.5px] leading-[20px] wrap-anywhere text-muted">
            <span class="flex items-center gap-[6px]">
              <span class="grid size-[20px] shrink-0 place-items-center rounded-full bg-selection text-[11.5px] font-bold text-accent" aria-hidden="true">
                <GitHubAvatar url={currentOverview.authorAvatarUrl}>
                  {currentOverview.author.slice(0, 1).toUpperCase()}
                </GitHubAvatar>
              </span>
              <strong>@{currentOverview.author}</strong>
            </span>
            <span class="flex max-w-full flex-wrap items-center gap-x-[6px] gap-y-[4px] @max-[465px]/pull:w-full
              [&_code]:rounded [&_code]:bg-group [&_code]:px-[5px] [&_code]:py-px">
              <code>{headBranchLabel}</code> <span class="inline-flex items-center gap-[5px]">→ <code>{currentOverview.baseBranch}</code></span>
            </span>
          </p>
          {#if description}
            <MarkdownDocument source={description} baseUrl={reviewUrl} resolveImage={resolveOverviewImage}
              findReferences={findOverviewReferences} />
          {/if}
          <footer class="mt-6 flex flex-wrap items-center justify-between gap-2 border-bs border-divider pt-5">
            <div class="flex flex-wrap items-center gap-x-[14px] gap-y-1">
              <ReviewTotals count={currentOverview.changedFiles} added={currentOverview.additions} removed={currentOverview.deletions} />
            </div>
            {#if files.length}
              <Button variant="primary" class="inline-flex items-center gap-2 px-4 py-2"
                onclick={() => void jumpToFile(order.find(index => !viewed.has(index)) ?? order[0])}>
                Review changes <Icon icon={arrowRight} class="ui-icon" aria-hidden="true" />
              </Button>
            {/if}
          </footer>
        </article>
      </div>
    {/if}
    {#if reviewError}
      <div class="flex items-center justify-between gap-2 bg-removed px-4 py-2 text-removed-ink" role="alert">
        <span class="wrap-anywhere">{reviewError}</span>
        {#if review === null && number !== null}
          <Button onclick={() => { if (number !== null) void openPull(number, restoringRevision); }}>Retry</Button>
        {/if}
      </div>
    {/if}
    {#if review}
      <div id="pr-diff-panel" role="tabpanel" aria-labelledby="pr-diff-tab" tabindex="0"
        hidden={panel !== "diff"} class:hidden={panel !== "diff"}
        class="min-h-0 min-w-0 flex-1 flex-col" class:flex={panel === "diff"}>
        {#if missing.length || files.length < review.changedFiles || review.comparisonDeferred}
          {@const current = review}
          <div class="flex shrink-0 flex-wrap items-start gap-2 border-be border-divider px-4 py-2 text-[0.85rem] text-muted">
            <details class="min-w-0 flex-1 basis-52">
              <summary>Some changes are missing or could not be verified</summary>
              {#if review.comparisonDeferred}
                <p class="m-0">Load the full Git comparison to verify GitHub’s patches against this revision.</p>
              {/if}
              {#if files.length < review.changedFiles}
                <p class="m-0">GitHub returned {files.length} of {review.changedFiles} changed files.</p>
              {/if}
              {#if missing.length}
                <ul class="m-0 max-h-40 list-disc overflow-y-auto ps-5">
                  {#each missing as file (file.path)}
                    <li class="wrap-anywhere">
                      {file.path}
                      {#if file.unavailable && (file.patch || file.pages)}
                        — Could not verify the end of the patch
                      {/if}
                    </li>
                  {/each}
                </ul>
              {/if}
            </details>
            <span>The download may need a lot of temporary disk space.</span>
            <Button disabled={loadingReview || writing || outdated}
              onclick={() => void openPull(current.number, current.revision, true)}>
              {loadingReview ? "Loading missing changes…" : "Load missing changes"}
            </Button>
          </div>
        {/if}
        {#if files.length && openedDiff}
          {#key reviewKey}
            <ReviewStream {files} {order} {categories} reviewedFiles={viewed} worktree={null}
              comparison={null} {checkout} {theme} {layout} {patches} sizeChange={() => null}
              github={{ ...scope, number: review.number, revision: review.revision, pageResource: review.pageResource,
                mergeBase: review.mergeBase ?? null, headRepository: review.headRepository ?? null }}
              busy={loadingReview || outdated}
              onactivefile={index => { if (panel === "diff") selected = index; }}
              onscroll={() => {}} onreview={index => mark([index], !viewed.has(index))} onstage={() => {}} bind:this={stream} />
          {/key}
        {:else if files.length === 0}
          <p class="m-0 p-5" role="status">{unavailableCount ? "No changes available." : "No changed files."}</p>
        {/if}
      </div>
    {:else if panel === "diff" && discovered[selected] && (discovered[selected].patch || discovered[selected].pages)}
      <ReviewStream {files} order={[selected]} {categories} reviewedFiles={viewed} worktree={null}
        comparison={null} {checkout} {theme} {layout} {patches} sizeChange={() => null} busy={true}
        onactivefile={() => {}} onscroll={() => {}} onreview={() => {}} onstage={() => {}} />
    {:else if needsLatest}
      <div class="p-5">
        <p class="mt-0 text-muted" role="status">The previously reviewed revision is unavailable.</p>
        <Button onclick={() => { if (number !== null) void openPull(number); }}>Open latest revision</Button>
      </div>
    {:else if !reviewError}
      <div class="px-5 pt-[12vh] text-center text-muted" role="status">
        <Icon icon={loadingReview ? loaderCircle : gitPullRequest}
          class={["mx-auto mb-3 block size-6", loadingReview && "motion-safe:animate-spin"]} aria-hidden="true" />
        {loadingReview ? "Loading pull request…" : review ? "No changed files." : "Choose a pull request from PRs."}
      </div>
    {/if}
  </div>

  <WorkspaceSidebar {sidebar}>
    {@render reviewTabs?.()}
    {#if reviewTabs}
      <div id="review-panel-pulls" class="grid shrink-0 gap-2 border-be border-divider px-[16px] py-4"
        role="tabpanel" tabindex="0" aria-labelledby="review-tab-pulls">
        {@render pullPicker()}
      </div>
    {:else}
      <section class="grid shrink-0 gap-2 border-be border-divider px-[16px] py-4" aria-label="Pull requests">
        {@render pullPicker()}
      </section>
    {/if}
    {#key review?.id}
      <ReviewFiles layout={fileSidebarLayout} {groups} {paths} {files} worktree={null} {lineTotals} status={progress}
        patchSummaries={patches} sizeChange={() => null} selected={panel === "diff" ? selected : null} {viewed} disabled={loadingReview || outdated}
        onselect={index => void jumpToFile(index)} onreview={mark}>
        {#if showViewedSyncError}
          <div class="mt-2 grid gap-1 border-bs border-divider pt-2 text-[0.85rem]">
            <p class={["m-0 flex items-center gap-1.5", syncingViewedMarks ? "text-muted" : "text-removed-ink"]}
              title={viewedSyncError} role="status">
              {#if syncingViewedMarks}
                <Icon icon={loaderCircle} class="ui-icon motion-safe:animate-spin" aria-hidden="true" />
                Syncing to GitHub…
              {:else}
                Couldn’t sync with GitHub
              {/if}
            </p>
            {#if !viewedStorageError}<p class="m-0 text-muted">Saved on this device</p>{/if}
            <Button class="justify-self-start" disabled={syncingViewedMarks || loadingReview} onclick={retryViewed}>
              Retry sync
            </Button>
          </div>
        {:else if review && files.length && (!viewedSyncAvailable || (localViewed.size && viewedAccessBlocked))}
          {#if !viewedStorageError}
            <p class="m-0 text-[0.85rem] text-muted" role="status">Saved on this device</p>
          {/if}
          {#if connectionExpired}
            <Button variant="text" onclick={onsettings}>Reconnect GitHub</Button>
          {:else if needsPrivateAccess}
            <p class="m-0 text-[0.85rem] text-muted" role="status">Enable private repository access to sync viewed marks.</p>
            <Button variant="text" onclick={onsettings}>Open GitHub Settings</Button>
          {:else if account && writeDenied === "repository"}
            <p class="m-0 text-[0.85rem] text-muted" role="status">GitHub denied viewed-mark sync for this repository.</p>
          {/if}
        {/if}
        {#if account && review && (readApprovalRequired || writeDenied === "organization")}
          <div class="grid gap-1 text-[0.85rem]" role="alert">
            <strong>GitHub organization approval required</strong>
            <p class="m-0 wrap-anywhere text-muted">
              An owner of {repositoryOwner} must approve the Diffest OAuth app
              before you can sync viewed marks for this repository. Once it’s approved, select Retry sync.
            </p>
          </div>
          <Button variant="text" onclick={() => {
            void invoke("github_open_organization_approval_help")
              .catch((error: unknown) => { syncError = failure(error); });
          }}>How to get approval</Button>
        {/if}
        {#if syncError}
          <p class="m-0 text-[0.85rem] wrap-anywhere text-removed-ink" role="alert">{syncError}</p>
        {/if}
        {#if viewedStorageError}
          <p class="m-0 text-[0.85rem] wrap-anywhere text-removed-ink" role="alert">{viewedStorageError}</p>
        {/if}
        {#if !showViewedSyncError && account && review && (syncError || writeDenied || readApprovalRequired)}
          <Button disabled={syncingViewedMarks || loadingReview} onclick={retryViewed}>Retry sync</Button>
        {/if}
      </ReviewFiles>
    {/key}
  </WorkspaceSidebar>
  {@render resize()}
</div>
{/if}
