<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { ReviewSelection, ReviewTab, Revisions, WorktreePatch } from "./revisions.js";
import Button from "./ui/button.svelte";
import Picker from "./ui/picker.svelte";

interface Properties {
  tab: ReviewTab;
  revisions: Revisions;
  range: ReviewSelection;
  commit: string;
  patches: WorktreePatch[] | null;
  busy: boolean;
  fetchStatus: string;
  onselect(tab: ReviewTab): void;
  oncompare(next: ReviewSelection): void;
  oncommit(commit: string): void;
  onfetch(): void;
}

const {
  tab, revisions, range, commit, patches, busy, fetchStatus, onselect, oncompare, oncommit, onfetch,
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
    choices: revisions.commits.length > 0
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
const commitDate = new Intl.DateTimeFormat([], { dateStyle: "medium" });
let tabList: HTMLDivElement | null = $state(null);
let commitList: HTMLDivElement | null = $state(null);

function formatCommitDate(timestamp: number | null): string {
  if (timestamp === null) return "";

  const millisecondsPerSecond = 1000;
  const date = new Date(timestamp * millisecondsPerSecond);
  return Number.isNaN(date.getTime()) ? "" : commitDate.format(date);
}

function selectionIndex(event: KeyboardEvent, index: number, count: number): number | null {
  const next = {
    ArrowLeft : (index + count - 1) % count,
    ArrowUp   : (index + count - 1) % count,
    ArrowRight: (index + 1) % count,
    ArrowDown : (index + 1) % count,
    Home      : 0,
    End       : count - 1,
  }[event.key];
  if (typeof next !== "number" || busy) return null;

  event.preventDefault();
  return next;
}

function moveTab(event: KeyboardEvent, index: number): void {
  if (event.key === "ArrowUp" || event.key === "ArrowDown") return;
  const next = selectionIndex(event, index, tabs.length);
  if (next === null) return;

  const item = tabs[next];
  if (!item) return;

  tabList?.querySelector<HTMLButtonElement>(`#review-tab-${ item.id }`)?.focus();
  onselect(item.id);
}

function moveCommit(event: KeyboardEvent, index: number): void {
  const next = selectionIndex(event, index, revisions.commits.length);
  if (next === null) return;

  const item = revisions.commits[next];
  if (!item) return;

  const button = commitList?.querySelectorAll("button").item(next);
  button?.focus();
  oncommit(item.id);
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
      <Picker id="target" label="Target" value={target} groups={branches} disabled={busy || !revisions.commits.length}
        placeholder={branchLabel(target)} onselect={value => changeBranch(value, "target")} />
      <svg class="ui-icon pointer-events-none absolute inset-x-0 top-1/2 col-start-1 col-end-2 mx-auto size-3 -translate-y-1/2 text-muted"
        aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3v10m-2-2 2 2 2-2" /></svg>
      <label for="base" class="justify-self-center text-muted">Source</label>
      <Picker id="base" label="Source" value={base} groups={branches} disabled={busy || !revisions.commits.length}
        placeholder={branchLabel(base)} onselect={value => changeBranch(value, "base")} />
    </div>
    <label class="mt-[0.45rem] flex items-center gap-[0.35rem] text-[0.9rem]">
      <input class="ui-checkbox" type="checkbox" checked={mode === "divergence"} disabled={busy || !revisions.commits.length}
        onclick={event => {
          event.preventDefault();
          oncompare({
            ...range,
            mode: mode === "divergence" ? "between" : "divergence",
          });
        }} />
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
      <strong id="recent-commits">Recent commits</strong>
      {#if revisions.commits.length}
        <div class="-mx-[0.2rem] mt-1 grid max-h-36 gap-px overflow-auto px-[0.2rem] py-px"
          role="radiogroup" aria-labelledby="recent-commits" bind:this={commitList}>
          {#each revisions.commits as item, index (item.id)}
            {@const date = formatCommitDate(item.timestamp)}
            <Button variant="row" class="px-1.5 py-1"
              type="button" role="radio" title={item.subject} aria-checked={commit === item.id} aria-disabled={busy}
              tabindex={commit === item.id || (!commit && index === 0) ? 0 : -1}
              onclick={() => { if (!busy) oncommit(item.id); }} onkeydown={event => moveCommit(event, index)}>
              <span class="block truncate text-[0.9rem]">{item.subject}</span>
              <span class="block text-[0.78rem] text-muted"><code>{item.id.slice(0, 7)}</code>{date ? ` · ${ date }` : ""}</span>
            </Button>
          {/each}
        </div>
      {:else}
        <p class="m-0 text-[0.9rem] text-muted">No commits yet.</p>
      {/if}
    {/if}
  </div>
</div>
