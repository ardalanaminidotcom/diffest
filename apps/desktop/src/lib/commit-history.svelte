<script lang="ts">
import type { CommitHistoryPage, CommitHistoryWindow } from "./revisions.js";
import { invoke } from "@tauri-apps/api/core";
import { onMount, tick } from "svelte";
import { selectionIndex } from "./selection-index.js";
import Button from "./ui/button.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  checkout: string;
  history: CommitHistoryWindow;
  commit: string;
  busy: boolean;
  oncommit(commit: string): void;
  onpages(pages: CommitHistoryPage[]): void;
}
/* eslint-enable @stylistic/key-spacing */

const { checkout, history, commit, busy, oncommit, onpages }: Properties = $props();

const rowHeight = 42;
const maxHeight = rowHeight * 4;
const overscan = 3;
const maxScrollHeight = 8_000_000;
const commitDate = new Intl.DateTimeFormat([], { dateStyle: "medium" });

let list: HTMLDivElement;
let measuredHeight = $state(0);
let scrollTop = $state(0);
let pending: Promise<void> | null = null;
let active = true;
let pageError = $state("");

const height = $derived(Math.min(history.total * rowHeight, maxScrollHeight));
const viewport = $derived(measuredHeight || maxHeight);

// Preserve access to both ends even when the full list exceeds the browser's layout limit.
const logicalHeight = $derived(history.total * rowHeight);
const scrollScale = $derived(Math.max(1, (logicalHeight - viewport) / Math.max(1, height - viewport)));
const logicalTop = $derived(scrollTop * scrollScale);
const first = $derived(Math.min(history.total - 1, Math.floor(logicalTop / rowHeight)));
const start = $derived(Math.max(0, first - overscan));
const end = $derived(Math.min(history.total, first + Math.ceil(viewport / rowHeight) + overscan));
const rows = $derived(history.pages.flatMap((page) => {
  const offset = Math.max(0, start - page.offset);
  return page.commits.slice(offset, Math.max(0, end - page.offset)).map((item, index) => ({
    item,
    position: page.offset + offset + index,
  }));
}).toSorted((a, b) => a.position - b.position));
const selectedVisible = $derived(rows.some(row => row.item.id === commit));
const firstLoaded = $derived(rows.some(row => row.position === first));

function formatCommitDate(timestamp: number | null): string {
  if (timestamp === null) return "";

  const millisecondsPerSecond = 1000;
  const date = new Date(timestamp * millisecondsPerSecond);
  return Number.isNaN(date.getTime()) ? "" : commitDate.format(date);
}

function separateDate(date: HTMLSpanElement): { destroy(): void; } {
  const footer = date.parentElement!;
  const author = date.previousElementSibling!;
  const label = date.lastElementChild!;
  const tightGap = 14;
  const observer = new globalThis.ResizeObserver(() => {
    const authorStart = author.getBoundingClientRect().left;
    const dateStart = footer.getBoundingClientRect().right - label.getBoundingClientRect().width;
    date.toggleAttribute("data-tight", dateStart - (authorStart + author.scrollWidth) < tightGap);
  });
  observer.observe(footer);
  observer.observe(author);
  observer.observe(label);
  return { destroy: () => observer.disconnect() };
}

function pageOffset(index: number): number {
  return Math.floor(index / history.pageSize) * history.pageSize;
}

function nearby(offset: number): boolean {
  return Math.abs(offset - pageOffset(first)) <= history.pageSize;
}

function missingPage(): number | null {
  for (let offset = pageOffset(start); offset < end; offset += history.pageSize) {
    const loaded = history.pages.some(page => page.offset === offset);
    if (!loaded) return offset;
  }

  return null;
}

async function readPage(offset: number): Promise<void> {
  const { tip } = history;
  if (!tip) return;

  try {
    const request = {
      checkout,
      tip,
      offset,
    };
    const result = await invoke<CommitHistoryPage>("commit_history_page", request);
    if (active && history.tip === tip && nearby(offset)) {
      const retained = history.pages.filter(page => nearby(page.offset));
      onpages([...retained, result]);
    }
  } catch (error) {
    if (active && nearby(offset)) pageError = String(error);
  }
}

async function loadVisible(): Promise<void> {
  const retained = history.pages.filter(page => nearby(page.offset));
  if (retained.length < history.pages.length) onpages(retained);

  let offset = missingPage();
  while (offset !== null) {
    if (!active || pageError) return;
    pending ??= readPage(offset).finally(() => {
      pending = null;
    });
    // eslint-disable-next-line no-await-in-loop -- The viewport can move while the one pending read completes.
    await pending;
    offset = missingPage();
  }
}

function scroll(): void {
  scrollTop = Math.max(0, list.scrollTop);
  const focused = globalThis.document.activeElement;
  if (focused instanceof globalThis.HTMLButtonElement && list.contains(focused)) {
    const index = Number(focused.dataset.commitIndex);
    if (index < start || index >= end) list.focus({ preventScroll: true });
  }
  if (!pending) void loadVisible();
}

function scrollToRow(index: number): void {
  const top = index * rowHeight;
  const bottom = top + rowHeight;
  const target = Math.max(top < logicalTop ? top : bottom - viewport, 0);
  if (top < logicalTop || bottom > logicalTop + viewport) {
    list.scrollTop = target / scrollScale;
    scrollTop = list.scrollTop;
  }
}

function retry(): void {
  pageError = "";
  void loadVisible();
}

async function moveCommit(event: KeyboardEvent, index: number): Promise<void> {
  if (busy) return;
  const next = selectionIndex(event, index, history.total);
  if (next === null) return;

  scrollToRow(next);
  await loadVisible();
  if (!active || busy || pageError) return;

  const item = rows.find(row => row.position === next)?.item;
  if (!item) return;
  await tick();
  list.querySelector<HTMLButtonElement>(`[data-commit-index="${ next }"]`)?.focus({ preventScroll: true });
  oncommit(item.id);
}

onMount(() => {
  scrollToRow(history.selectedIndex ?? 0);
  void loadVisible();
  return () => {
    active = false;
  };
});
</script>

<div class="-mx-[8px] mt-[8px] overflow-auto overscroll-none px-px [overflow-anchor:none]" style:max-height={`${ maxHeight }px`}
  role="radiogroup" aria-labelledby="commit-history" tabindex={selectedVisible ? -1 : 0}
  bind:this={list} bind:clientHeight={measuredHeight} onscroll={scroll}
  onkeydown={event => { if (event.target === list) void moveCommit(event, first); }}>
  <div class="relative overflow-y-clip" style:height={`${ height }px`}>
    {#each rows as { item, position } (item.id)}
      {@const date = formatCommitDate(item.timestamp)}
      <Button variant="row" class="absolute inset-x-0 w-full px-[7px] py-1 focus-visible:-outline-offset-2"
        style={`top: ${ scrollTop + position * rowHeight - logicalTop }px; height: ${ rowHeight - 1 }px`}
        data-commit-index={position} role="radio" title={item.subject} aria-checked={commit === item.id}
        aria-disabled={busy} aria-posinset={position + 1} aria-setsize={history.total}
        tabindex={commit === item.id ? 0 : -1}
        onclick={() => { if (!busy) oncommit(item.id); }} onkeydown={event => void moveCommit(event, position)}>
        <span class="block truncate text-[0.9rem] font-[550]">{item.subject}</span>
        <span class="flex items-center gap-1.5 text-[0.78rem] text-muted">
          <code class="shrink-0 rounded-[4px] bg-group px-[4px]">{item.id.slice(0, 7)}</code>
          <span class="shrink-0" aria-hidden="true">·</span>
          <span class="truncate" title={item.author}>{item.author}</span>
          {#if date}
            <span class="group ms-auto flex shrink-0 items-baseline gap-1.5 whitespace-nowrap" use:separateDate>
              <span class="hidden group-data-[tight]:inline" aria-hidden="true">·</span>
              <span>{date}</span>
            </span>
          {/if}
        </span>
      </Button>
    {/each}
    {#if !pageError && !firstLoaded}
      <span class="absolute inset-x-0 px-1.5 text-[0.9rem] text-muted"
        style:top={`${ scrollTop }px`} role="status">Loading commits…</span>
    {/if}
  </div>
</div>
{#if pageError}
  <p class="m-0 text-[0.9rem] wrap-anywhere text-muted" role="alert">{pageError}</p>
  <Button onclick={retry}>Retry</Button>
{/if}
