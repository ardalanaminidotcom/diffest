<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import arrowDown from "@iconify-icons/lucide/arrow-down";
import check from "@iconify-icons/lucide/check";
import CommitHistory from "./commit-history.svelte";
import {
  type CommitHistoryPage,
  type CommitHistoryWindow,
  type ReviewSelection,
  type ReviewTab,
  type Revisions,
  type WorktreePatch,
  rangeBranchChoices,
} from "./revisions.js";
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
  oncompare(next: ReviewSelection): void;
  oncommit(commit: string): void;
}

const {
  tab, revisions, range, checkout, commit, commitHistory, historyVersion, onhistorypages, patches,
  busy, oncompare, oncommit,
}: Properties = $props();

const { base, target, mode } = $derived(range);

const staged = $derived(patches?.filter(patch => patch.side === "staged").length ?? 0);
const unstaged = $derived((patches?.length ?? 0) - staged);
const branches = $derived(rangeBranchChoices(revisions));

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

<div class="shrink-0 border-be border-divider p-[16px]">
  <div id="review-panel-worktree" role="tabpanel" aria-labelledby="review-tab-worktree" hidden={tab !== "worktree"} tabindex="0">
    <strong class="text-[14px]">Uncommitted changes</strong>
    <p class="m-0 mt-1 text-[12px] text-muted">{staged} staged · {unstaged} unstaged</p>
  </div>

  <div id="review-panel-range" role="tabpanel" aria-labelledby="review-tab-range" hidden={tab !== "range"}>
    <div class="relative grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-[8px] gap-y-[6px] text-[0.9rem]">
      <label for="target" class="text-muted">Target</label>
      <Picker id="target" label="Target" value={target} groups={branches} disabled={busy || !branches.length}
        placeholder={branchLabel(target)} onselect={value => changeBranch(value, "target")} />
      <label for="base" class="text-muted">Source</label>
      <Picker id="base" label="Source" value={base} groups={branches} disabled={busy || !branches.length}
        placeholder={branchLabel(base)} onselect={value => changeBranch(value, "base")} />
      <Button variant="quiet" class="absolute col-[1/2] row-[1/3] h-[20px] min-h-0 w-[30px] place-self-center
        rounded-[5px] text-muted enabled:hover:bg-selection enabled:hover:text-accent focus-visible:text-accent" title="Swap source and target"
        aria-label="Swap source and target" disabled={busy || !base || !target || base === target}
        onclick={() => oncompare({ ...range, base: target, target: base })}>
        <Icon icon={arrowDown} class="size-[13px]" aria-hidden="true" />
      </Button>
    </div>
    <label class="mt-[10px] flex items-center gap-[6px] text-[0.9rem]">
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
    <p class="m-0 ms-[20px] mt-[2px] text-[0.8rem] text-muted">
      {mode === "divergence" ? "Compare from the common ancestor." : "Compare the selected branch tips."}
    </p>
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
