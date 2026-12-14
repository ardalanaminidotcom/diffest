<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { DiffLayout } from "./revisions.js";
import type { Theme } from "./theme.js";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import check from "@iconify-icons/lucide/check";
import { invoke } from "@tauri-apps/api/core";
import { type Snippet, onMount, tick, untrack } from "svelte";
import { type Categorization, type FileCategory, type FileSidebarLayout, groupFiles } from "./category-settings.js";
import { reviewFileOrder, samePaths } from "./file-hierarchy.js";
import { savePull, savedPull, savedSnapshot } from "./github-review-session.js";
import {
  type ViewedChange, claimLocalViewed, clearLocalViewed, pendingViewed, saveLocalViewed,
} from "./github-viewed-storage.js";
import {
  type GitHubAccount, type GitHubProject, type GitHubPull, type GitHubPullCatalog,
  type GitHubReview, type GitHubRevision, type GitHubViewedState,
  githubError, githubSessionExpired, githubViewedUnavailable, sameGitHubRevision,
} from "./github.js";
import { parseReviewPatch } from "./patch.js";
import ReviewFileTree from "./review-file-tree.svelte";
import ReviewFilesHeader from "./review-files-header.svelte";
import ReviewStream from "./review-stream.svelte";
import Button from "./ui/button.svelte";
import Picker, { type Choice } from "./ui/picker.svelte";

interface Properties {
  project: GitHubProject;
  account: GitHubAccount | null;
  connectionExpired: boolean;
  pullCatalogs: Map<string, GitHubPullCatalog>;
  repositories: Array<{
    name: string;
    fullName: string;
  }>;
  onrepository(name: string): void;
  onsettings(): void;
  active: boolean;
  collapsed: boolean;
  visible: boolean;
  filesWidth: number;
  fileSidebarLayout: FileSidebarLayout;
  mainCheckout: string | null;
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
  project, account, connectionExpired, pullCatalogs, repositories, onrepository, onsettings, active, collapsed, visible,
  filesWidth, fileSidebarLayout, mainCheckout, categoryVersion, layout, theme,
  resize, reviewTabs, onexpired,
}: Properties = $props();

let number = $state<number | null>(null);
let catalog = $state.raw<GitHubPullCatalog | null>(null);
let review = $state.raw<GitHubReview | null>(null);
let writeDenied = $state(false);
let viewedPaths = $state.raw<string[] | null>(null);
let localViewed = $state.raw(new Map<string, boolean>());
let loadingPulls = $state(false);
let loadingReview = $state(false);
let writing = $state(false);
let outdated = $state(false);
let restoringRevision = $state.raw<GitHubRevision | null>(null);
let needsLatest = $state(false);
let unviewed = $state(false);
let pickerError = $state("");
let reviewError = $state("");
let syncError = $state("");
let failedWrite = $state.raw<{
  change: ViewedChange;
  message: string;
} | null>(null);
let stream = $state<ReturnType<typeof ReviewStream>>();
let retainedScroll = $state.raw<ReviewScrollPosition | null>(null);
let selected = $state(0);
let listRequest = 0;
let catalogLoadedAt: number | null = null;
let reviewRequest = 0;
let viewEpoch = 0;
let syncingEpoch: number | null = null;
let disposed = false;
let lastPublicCheck: number | null = null;
let preserveLayoutOnSync = false;
let previousAccount: GitHubAccount | null | "initial" = "initial";

const keepAliveMs = 45_000;
const catalogFreshnessMs = 60_000;
const publicCheckInterval = 5 * catalogFreshnessMs;
const scope = $derived({
  accountId : account?.id ?? null,
  repository: project.repository,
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
  if (digits) return choice.value.startsWith(digits);
  return choice.searchText?.toLowerCase().includes(query) ?? false;
}
const pullGroups = $derived.by(() => {
  if (!catalog) return [];
  if (catalog.requested === null) {
    const group = {
      label  : "Open pull requests",
      choices: catalog.pulls.map(pullChoice),
    };
    return [group];
  }

  const numbers = new Set(catalog.requested);
  return [
    {
      label: "Review requested",
      choices: catalog.pulls.filter(item => numbers.has(item.number)).map(pullChoice),
    },
    {
      label: "Other open PRs",
      choices: catalog.pulls.filter(item => !numbers.has(item.number)).map(pullChoice),
    },
  ].filter(group => group.choices.length);
});
const files = $derived(review?.files ?? []);
const paths = $derived(files.map(file => file.path));
const viewed = $derived.by(() => {
  const viewedPathSet = new Set(viewedPaths);
  for (const [path, checked] of localViewed) {
    if (checked) viewedPathSet.add(path);
    else viewedPathSet.delete(path);
  }
  return new Set(paths.flatMap((path, index) => viewedPathSet.has(path) ? [index] : []));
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
const visibleGroups = $derived.by(() => {
  if (!unviewed) return groups;

  const pending = new Map<string, Map<string | null, number[]>>();
  for (const [category, subgroups] of groups) {
    const remaining = new Map<string | null, number[]>();
    for (const [subcategory, indices] of subgroups) {
      const unmarked = indices.filter(index => !viewed.has(index));
      if (unmarked.length > 0) remaining.set(subcategory, unmarked);
    }
    if (remaining.size > 0) pending.set(category, remaining);
  }
  return pending;
});
const order = $derived(reviewFileOrder(paths, groups, fileSidebarLayout));
const unavailableCount = $derived(Math.max(0, (review?.changedFiles ?? 0) - files.length));
const lineTotals = $derived({
  added  : review?.additions ?? files.reduce((total, file) => total + file.additions, 0),
  removed: review?.deletions ?? files.reduce((total, file) => total + file.deletions, 0),
});
const progress = $derived.by(() => {
  if (!review) return "";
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
const patches = $derived(files.map(file => parseReviewPatch(file, false)));
const missing = $derived(files.filter((file, index) => !file.patch
  || patches[index].added < file.additions || patches[index].removed < file.deletions));
const reviewKey = $derived(review ? `${ review.id }/${ review.revision.base }/${ review.revision.head }` : "");

function failure(error: unknown): string {
  if (githubSessionExpired(error)) onexpired();
  return githubError(error);
}

async function loadPulls(): Promise<void> {
  if (loadingPulls) return;
  const request = ++listRequest;
  const key = catalogKey;
  loadingPulls = true;
  pickerError = "";
  try {
    const list = await invoke<GitHubPullCatalog>("github_pulls", scope);
    if (!disposed && request === listRequest && key === catalogKey) {
      pullCatalogs.set(key, list);
      catalog = list;
      catalogLoadedAt = Date.now();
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

function applyViewed(current: GitHubReview, latest: GitHubViewedState, checked = true): void {
  // A probe without access can echo the pinned revision. Keep an update notice until Refresh.
  const changed = !sameGitHubRevision(current.revision, latest.revision);
  if (changed || checked) outdated = changed;
  if (!outdated) {
    if (preserveLayoutOnSync) stream?.keepViewedLayout();
    preserveLayoutOnSync = false;
    viewedPaths = latest.viewed;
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
  try {
    localViewed = pendingViewed(reviewKey, scope.accountId);
  } catch {
    syncError = "Could not read the viewed marks saved on this device.";
  }
}

function rememberViewed(change: ViewedChange): void {
  try {
    saveLocalViewed(reviewKey, scope.accountId, change);
    localViewed = pendingViewed(reviewKey, scope.accountId);
  } catch {
    syncError = "Could not save the viewed marks on this device.";
  }
}

async function syncLocalViewed(current: GitHubReview, epoch: number): Promise<void> {
  const { accountId } = scope;
  if (accountId === null || viewedPaths === null || outdated || localViewed.size === 0 || !visible) return;

  const key = reviewKey;
  writing = true;
  try {
    claimLocalViewed(key, accountId);
    const pending = pendingViewed(key, accountId);
    for (const checked of [true, false]) {
      const changes = [...pending].filter(([, value]) => value === checked).map(([path]) => path);
      if (changes.length === 0) continue;

      const change = {
        paths : changes,
        viewed: checked,
      };
      // eslint-disable-next-line no-await-in-loop -- Recheck the revision before sending each group of marks.
      const latest = await setViewed(current, change);
      if (sameGitHubRevision(current.revision, latest.revision) && latest.viewed !== null) {
        const remote = new Set(latest.viewed);
        clearLocalViewed(key, accountId, {
          paths : changes.filter(path => remote.has(path) === checked),
          viewed: checked,
        });
      }
      if (disposed || epoch !== viewEpoch) return;
      applyViewed(current, latest);
      if (outdated || latest.viewed === null) return;
      writeDenied = false;
      localViewed = pendingViewed(key, accountId);
    }
  } catch (error) {
    if (disposed || epoch !== viewEpoch) return;
    if (githubViewedUnavailable(error)) {
      writeDenied = true;
      return;
    }
    if (githubSessionExpired(error)) {
      onexpired();
      return;
    }
    syncError = failure(error);
  } finally {
    if (!disposed && epoch === viewEpoch) writing = false;
  }
}

async function syncViewed(): Promise<void> {
  const current = review;
  const epoch = viewEpoch;
  if (!current || syncingEpoch === epoch || writing || loadingReview || !visible
    || globalThis.document.hidden) return;

  const now = Date.now();
  const checkPublic = project.repository.public
    && (lastPublicCheck === null || now - lastPublicCheck >= publicCheckInterval);
  if (!account && !checkPublic) return;
  if (checkPublic) lastPublicCheck = now;

  syncingEpoch = epoch;
  try {
    const latest = await invoke<GitHubViewedState>("github_viewed", {
      ...scope,
      number  : current.number,
      revision: current.revision,
      ...checkPublic && { checkPublic },
    });
    if (disposed || epoch !== viewEpoch) return;

    syncError = "";
    const accessGranted = viewedPaths === null && latest.viewed !== null && catalog?.requested === null;
    applyViewed(current, latest, checkPublic || latest.viewed !== null || latest.revisionChecked === true);
    if (latest.sessionExpired && account) {
      onexpired();
      return;
    }
    if (accessGranted && !outdated) void loadPulls();
    await syncLocalViewed(current, epoch);
  } catch (error) {
    if (!disposed && epoch === viewEpoch) syncError = failure(error);
  } finally {
    if (syncingEpoch === epoch) syncingEpoch = null;
  }
}

async function openPull(next: number, expected: GitHubRevision | null = null): Promise<void> {
  restoringRevision = expected;
  needsLatest = false;
  if (number !== next) {
    review = null;
    viewedPaths = null;
    localViewed = new Map();
    outdated = false;
  }
  number = next;
  const request = ++reviewRequest;
  const openingAccount = account;
  viewEpoch++;
  loadingReview = true;
  writing = false;
  failedWrite = null;
  reviewError = "";
  syncError = "";
  try {
    const opened = await invoke<GitHubReview>("github_open_pull", {
      ...scope,
      number: next,
    });
    if (disposed || request !== reviewRequest) return;
    if (expected && !sameGitHubRevision(expected, opened.revision)) {
      needsLatest = true;
      return;
    }

    restoringRevision = null;
    if (!review || !sameGitHubRevision(review.revision, opened.revision)) selected = 0;
    review = opened;
    const sameAccount = account === openingAccount;
    writeDenied = false;
    viewedPaths = sameAccount ? opened.viewed : null;
    if (sameAccount && account && opened.sessionExpired) onexpired();
    lastPublicCheck = Date.now();
    localViewed = new Map();
    outdated = false;
    savePull(project, opened);
    loadLocalMarks();
  } catch (error) {
    if (disposed || request !== reviewRequest) return;
    if (account !== openingAccount) {
      void openPull(next, expected);
      return;
    }
    reviewError = failure(error);
  } finally {
    if (!disposed && request === reviewRequest) loadingReview = false;
  }
  if (!disposed && request === reviewRequest) {
    const accountChanged = account !== openingAccount;
    const marksToSync = viewedPaths !== null && localViewed.size > 0;
    if (accountChanged || marksToSync) void syncViewed();
  }
}

async function writeViewed(change: ViewedChange): Promise<void> {
  const current = review;
  if (!current || writing || loadingReview || outdated) return;
  if (viewedPaths === null || writeDenied || localViewed.size > 0) {
    syncError = "";
    rememberViewed(change);
    if (viewedPaths !== null && !writeDenied) void syncViewed();
    return;
  }

  const epoch = ++viewEpoch;
  writing = true;
  failedWrite = null;
  syncError = "";
  try {
    const latest = await setViewed(current, change);
    if (disposed || epoch !== viewEpoch) return;
    applyViewed(current, latest);
    if (!outdated && latest.viewed === null) rememberViewed(change);
  } catch (error) {
    if (disposed || epoch !== viewEpoch) return;
    const expired = githubSessionExpired(error);
    if (expired || githubViewedUnavailable(error)) {
      writeDenied = !expired;
      rememberViewed(change);
      if (expired) onexpired();
      return;
    }

    failedWrite = {
      change,
      message: failure(error),
    };

    // A group write can partially succeed before GitHub returns an error.
    writing = false;
    await syncViewed();
  } finally {
    if (!disposed && epoch === viewEpoch) writing = false;
  }
}

function mark(fileIndices: number[], checked: boolean): void {
  void writeViewed({
    paths : fileIndices.map(index => paths[index]),
    viewed: checked,
  });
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
      catalog &&= {
        ...catalog,
        requested: null,
      };
      catalogLoadedAt = null;
      writing = false;
      viewedPaths = null;
      writeDenied = false;
      failedWrite = null;
      syncError = "";
      if (review) loadLocalMarks();
      if (visible) loadStalePulls();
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
  if (!visible) return;

  untrack(() => {
    if (catalogLoadedAt === null) loadStalePulls();
    void syncViewed();
  });
});

onMount(() => {
  const saved = savedPull(project);
  const requested = project.number ?? saved?.number;
  if (typeof requested === "number") {
    const expected = saved?.number === requested ? saved.revision : null;
    const snapshot = expected ? savedSnapshot(project) : null;
    if (snapshot?.number === requested && expected && sameGitHubRevision(snapshot.revision, expected)) {
      number = requested;
      review = snapshot;
      loadLocalMarks();
      void syncViewed();
    } else {
      void openPull(requested, expected);
    }
  }

  const timer = globalThis.setInterval(() => void syncViewed(), keepAliveMs);
  return () => {
    disposed = true;
    globalThis.clearInterval(timer);
  };
});
</script>

{#snippet openOnGitHub()}
  {#if review}
    <a class="shrink-0 text-accent underline underline-offset-2" href={`https://github.com/${ project.repository.fullName }/pull/${ review.number }`}
      onclick={event => {
        event.preventDefault();
        void invoke("github_open_on_web", { repository: project.repository, number: review?.number })
          .catch((error: unknown) => { reviewError = failure(error); });
      }}>Open on GitHub</a>
  {/if}
{/snippet}

{#snippet pullPicker()}
  {#if !reviewTabs}<h2 class="m-0 border-be border-divider pb-1 text-[0.9rem]">PRs</h2>{/if}
  {#if repositories.length > 1}
    <Picker id="pull-repository-picker" label="Pull request repository" value={project.repository.fullName.toLowerCase()}
      groups={[{ choices: repositories.map(remote => ({ value: remote.fullName.toLowerCase(), label: remote.fullName, hint: remote.name })) }]}
      disabled={writing || loadingReview} onselect={onrepository} />
  {/if}
  <Picker id="pull-request-picker" label="Open pull requests" value={number?.toString() ?? ""} groups={pullGroups}
    placeholder="Select a pull request" minMenuWidth={224} disabled={writing}
    displayValue={review ? `#${review.number} ${review.title}${review.state === "merged" ? " · Merged" : review.state === "closed" ? " · Closed" : ""}` : undefined}
    onopen={loadStalePulls} reload={{ label: "Reload pull requests", loading: loadingPulls, run: () => void loadPulls() }}
    search={{ label: "Title or number", emptyMessage: "No matching open pull requests", matches: matchesPull }} onselect={value => {
      const next = Number(value);
      if (number !== next || !review) void openPull(next);
    }} />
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

{#if active}
<div class={[
  "grid min-h-0 min-w-0 flex-1 transition-[grid-template-columns] duration-260 ease-sidebar motion-reduce:transition-none",
  "has-[[data-resizing]]:transition-none",
  collapsed ? "grid-cols-[minmax(0,1fr)_0px]" : "grid-cols-[minmax(0,1fr)_var(--files-width)]",
]} style:--files-width={`${ filesWidth }px`}>
  <div class="flex min-h-0 min-w-0 flex-col">
    {#if review}
      <header class="max-h-[40%] overflow-auto border-be border-divider bg-toolbar px-4 py-3">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <h2 class="m-0 min-w-0 text-[1.1rem] wrap-anywhere">{review.title} <span class="font-normal text-muted">#{review.number}</span></h2>
          {@render openOnGitHub()}
        </div>
        <p class="m-0 mt-1 text-[0.85rem] wrap-anywhere text-muted">
          {review.state === "merged" ? "Merged" : review.state === "closed" ? "Closed" : review.draft ? "Draft" : "Open"}
          · @{review.author} · <code>{review.headBranch}</code> → <code>{review.baseBranch}</code>
        </p>
        {#if review.description}
          <p class="my-2 max-w-[75ch] whitespace-pre-wrap wrap-anywhere">{review.description}</p>
        {/if}
        <div class="mt-2 flex flex-wrap items-center gap-2">
          <span class="text-[0.85rem] text-muted" title={`Base ${ review.revision.base } · Head ${ review.revision.head }`}>
            Base <code>{review.revision.base.slice(0, 7)}</code> · Head <code>{review.revision.head.slice(0, 7)}</code>
          </span>
          <div class="ms-auto flex flex-wrap items-center gap-2">
            {#if outdated}<span class="text-accent" role="status">New changes available</span>{/if}
            <Button disabled={loadingReview || writing} onclick={() => void openPull(review?.number ?? 0)}>
              {loadingReview ? "Refreshing…" : "Refresh"}
            </Button>
          </div>
        </div>
        {#if missing.length || files.length < review.changedFiles}
          <details class="mt-2 text-[0.85rem]">
            <summary>Some changed content is unavailable from GitHub</summary>
            {#if files.length < review.changedFiles}
              <p class="m-0">
                GitHub returned {files.length} of {review.changedFiles} changed files.
              </p>
            {/if}
            {#if missing.length}
              <p class="m-0">GitHub omitted some or all patch lines for these files.</p>
              <ul class="m-0 list-disc ps-5">
                {#each missing as file (file.path)}<li class="wrap-anywhere">{file.path}</li>{/each}
              </ul>
            {/if}
          </details>
        {/if}
      </header>
    {/if}
    {#if reviewError}
      <div class="flex items-center justify-between gap-2 bg-removed px-4 py-2 text-removed-ink" role="alert">
        <span class="wrap-anywhere">{reviewError}</span>
        {#if review === null && number !== null}
          <Button onclick={() => { if (number !== null) void openPull(number, restoringRevision); }}>Retry</Button>
        {/if}
      </div>
    {/if}
    {#if review && files.length}
      {#key reviewKey}
        <ReviewStream {files} {order} {categories} reviewedFiles={viewed} worktree={null}
          comparison={null} checkout="" {theme} {layout} {patches} sizeChange={() => null}
          busy={loadingReview || writing || outdated} onactivefile={index => { selected = index; }}
          onscroll={() => {}} onreview={index => mark([index], !viewed.has(index))} onstage={() => {}} bind:this={stream}>
          {#snippet unavailable()}
            <p class="m-0 px-[0.8rem] py-[0.55rem] text-muted">
              Diff unavailable from GitHub · {@render openOnGitHub()}
            </p>
          {/snippet}
        </ReviewStream>
      {/key}
    {:else if needsLatest}
      <div class="p-5">
        <p class="mt-0 text-muted" role="status">The previously reviewed revision is unavailable.</p>
        <Button onclick={() => { if (number !== null) void openPull(number); }}>Open latest revision</Button>
      </div>
    {:else if !reviewError}
      <div class="p-5" role="status">
        {loadingReview ? "Loading pull request…" : review ? "No changed files." : "Choose a pull request from PRs."}
      </div>
    {/if}
  </div>

  <div class="col-start-2 row-start-1 flex min-h-0 min-w-0 justify-end overflow-clip">
    <aside id="changed-files" class="box-border flex w-[max(100%,var(--files-width))] flex-none flex-col overflow-auto overscroll-none
      border-s border-divider bg-surface" aria-label="File sidebar" inert={collapsed}>
      {@render reviewTabs?.()}
      {#if reviewTabs}
        <div id="review-panel-pulls" class="grid gap-2 border-be border-divider px-3 py-2"
          role="tabpanel" tabindex="0" aria-labelledby="review-tab-pulls">
          {@render pullPicker()}
        </div>
      {:else}
        <section class="grid gap-2 border-be border-divider px-3 py-2" aria-label="Pull requests">
          {@render pullPicker()}
        </section>
      {/if}
      <ReviewFilesHeader count={files.length} viewed={viewed.size} {lineTotals} status={progress}>
        {#if review && files.length}
          {#if viewedPaths === null || localViewed.size}
            <p class="m-0 text-[0.85rem] text-muted" role="status">Saved on this device</p>
            {#if connectionExpired}
              <Button variant="text" onclick={onsettings}>Reconnect GitHub</Button>
            {:else if account && writeDenied}
              <p class="m-0 text-[0.85rem] text-muted" role="status">GitHub denied viewed-mark sync for this repository.</p>
            {/if}
          {/if}
          <label class="flex items-center gap-2 text-[0.85rem]">
            <span class="ui-checkbox-control">
              <input class="ui-checkbox" type="checkbox" bind:checked={unviewed} />
              <Icon icon={check} class="ui-checkbox-check" aria-hidden="true" />
            </span>
            Unviewed only
          </label>
        {/if}
        {#if syncError}
          <p class="m-0 text-[0.85rem] wrap-anywhere text-removed-ink" role="alert">{syncError}</p>
        {/if}
        {#if failedWrite && !outdated}
          <p class="m-0 text-[0.85rem] wrap-anywhere text-removed-ink" role="alert">Could not save the viewed change. {failedWrite.message}</p>
          <Button onclick={() => { if (failedWrite) void writeViewed(failedWrite.change); }}>Retry viewed change</Button>
        {:else if account && (syncError || writeDenied)}
          <Button disabled={writing || loadingReview} onclick={() => void syncViewed()}>Retry sync</Button>
        {/if}
      </ReviewFilesHeader>
      {#if files.length && (!unviewed || viewed.size < files.length)}
        {#key reviewKey}
          <ReviewFileTree layout={fileSidebarLayout} groups={visibleGroups} {paths} {files} worktree={null}
            patchSummaries={patches} sizeChange={() => null} {selected} {viewed} disabled={loadingReview || writing || outdated}
            onselect={index => {
              selected = index;
              stream?.jumpTo(index);
            }} onreview={mark} />
        {/key}
      {/if}
    </aside>
  </div>
  {@render resize()}
</div>
{/if}
