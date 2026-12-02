<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type {
  CommitHistoryPage, CommitHistoryWindow, ReviewSelection, ReviewTab, Revisions, WorktreePatch,
} from "./revisions.js";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import arrowDown from "@iconify-icons/lucide/arrow-down";
import check from "@iconify-icons/lucide/check";
import CommitHistory from "./commit-history.svelte";
import { selectionIndex } from "./selection-index.js";
import Button from "./ui/button.svelte";
import Picker from "./ui/picker.svelte";

interface Properties {
  tab: ReviewTab;
  revisions: Revisions;
  range: ReviewSelection;
  checkout: string;
  commit: string;
  commitHistory: CommitHistoryWindow | null;
  historyVersion: number;
  onhistorypages(pages: CommitHistoryPage[]): void;
  patches: WorktreePatch[] | null;
  busy: boolean;
  fetchStatus: string;
  onselect(tab: ReviewTab): void;
  oncompare(next: ReviewSelection): void;
  oncommit(commit: string): void;
  onfetch(): void;
}

const {
  tab, revisions, range, checkout, commit, commitHistory, historyVersion, onhistorypages, patches,
  busy, fetchStatus, onselect, oncompare, oncommit, onfetch,
}: Properties = $props();

const { base, target, mode } = $derived(range);

const tabs = [
  {
    id   : "worktree",
    label: "Work tree",
  },
  {
    id   : "commit",
    label: "Commit",
  },
  {
    id   : "range",
    label: "Range",
  },
] as const;
const remotes = $derived([...revisions.remoteBranches, ...revisions.syncedRemoteBranches ?? []]);
const staged = $derived(patches?.filter(patch => patch.side === "staged").length ?? 0);
const unstaged = $derived((patches?.length ?? 0) - staged);
const branches = $derived([
  {
    choices: revisions.hasHead
      ? [
          {
            value: "HEAD",
            label: "HEAD",
          },
        ]
      : [],
  },
  {
    label  : "Local branches",
    choices: revisions.branches.map(label => ({
      value: `refs/heads/${ label }`,
      label,
    })),
  },
  {
    label  : "Remote branches",
    choices: remotes.map(label => ({
      value: `refs/remotes/${ label }`,
      label,
    })),
  },
].filter(group => group.choices.length));
let tabList: HTMLDivElement | null = $state(null);

function moveTab(event: KeyboardEvent, index: number): void {
  if (busy || event.key === "ArrowUp" || event.key === "ArrowDown") return;
  const next = selectionIndex(event, index, tabs.length);
  if (next === null) return;

  const item = tabs[next];
  if (!item) return;

  tabList?.querySelector<HTMLButtonElement>(`#review-tab-${ item.id }`)?.focus();
  onselect(item.id);
}

function changeBranch(value: string, endpoint: "base" | "target"): void {
  if (value === range[endpoint]) return;

  oncompare({
    ...range,
    [endpoint]: value,
  });
}

function branchLabel(value: string): string {
  return value.replace(/^refs\/(heads|remotes)\//u, "") || "Choose a branch";
}
</script>

<div class="mx-3 grid grid-cols-3 border-be border-divider" role="tablist" aria-label="Review mode" bind:this={tabList}>
  {#each tabs as item, index (item.id)}
    <Button variant="tab" class="text-[0.9rem] compact:text-[0.76rem]"
      id={`review-tab-${ item.id }`} role="tab" aria-controls={`review-panel-${ item.id }`}
      aria-selected={tab === item.id} tabindex={tab === item.id ? 0 : -1} aria-disabled={busy}
      onclick={() => { if (!busy) onselect(item.id); }} onkeydown={event => moveTab(event, index)}>
      {item.label}
    </Button>
  {/each}
</div>

<div class="border-be border-divider px-[0.8rem] py-[0.6rem]">
  <div id="review-panel-worktree" role="tabpanel" aria-labelledby="review-tab-worktree" hidden={tab !== "worktree"} tabindex="0">
    <strong>Uncommitted changes</strong>
    <p class="m-0 text-[0.9rem] text-muted">{staged} staged · {unstaged} unstaged</p>
  </div>

  <div id="review-panel-range" role="tabpanel" aria-labelledby="review-tab-range" hidden={tab !== "range"}>
    <div class="relative grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-[0.45rem] gap-y-[0.32rem] text-[0.9rem]">
      <label for="target" class="justify-self-center text-muted">Target</label>
      <Picker id="target" label="Target" value={target} groups={branches} disabled={busy || !branches.length}
        placeholder={branchLabel(target)} onselect={value => changeBranch(value, "target")} />
      <Icon icon={arrowDown} class="ui-icon pointer-events-none absolute inset-x-0 top-1/2 col-start-1 col-end-2 mx-auto size-3 -translate-y-1/2 text-muted"
        aria-hidden="true" />
      <label for="base" class="justify-self-center text-muted">Source</label>
      <Picker id="base" label="Source" value={base} groups={branches} disabled={busy || !branches.length}
        placeholder={branchLabel(base)} onselect={value => changeBranch(value, "base")} />
    </div>
    <label class="mt-[0.45rem] flex items-center gap-[0.35rem] text-[0.9rem]">
      <span class="ui-checkbox-control">
        <input class="ui-checkbox" type="checkbox" checked={mode === "divergence"} disabled={busy || !branches.length}
          onclick={event => {
            event.preventDefault();
            oncompare({
              ...range,
              mode: mode === "divergence" ? "between" : "divergence",
            });
          }} />
        <Icon icon={check} class="ui-checkbox-check" aria-hidden="true" />
      </span>
      Compare since divergence
    </label>
    <p class="m-0 ms-[1.3rem] text-[0.8rem] text-muted">
      {mode === "divergence" ? "Compare from the common ancestor." : "Compare the selected branch tips."}
    </p>
    <div class="mt-[0.45rem] flex flex-wrap items-center gap-[0.35rem]">
      <Button disabled={busy} onclick={onfetch}>Fetch branches</Button>
      <span class="text-[0.8rem] wrap-anywhere text-muted" role="status">{fetchStatus}</span>
    </div>
  </div>

  <div id="review-panel-commit" role="tabpanel" aria-labelledby="review-tab-commit" hidden={tab !== "commit"}>
    {#if tab === "commit"}
      <strong id="commit-history">Commit history</strong>
      {#if commitHistory?.total}
        {#key historyVersion}
          <CommitHistory history={commitHistory} {checkout} {commit} {busy} {oncommit} onpages={onhistorypages} />
        {/key}
      {:else if commitHistory}
        <p class="m-0 text-[0.9rem] text-muted">No commits yet.</p>
      {:else if busy}
        <p class="m-0 text-[0.9rem] text-muted" role="status">Loading commit history…</p>
      {/if}
    {/if}
  </div>
</div>
