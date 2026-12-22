<script module lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface ChoiceSearch {
  label: string;
  emptyMessage: string;
  matches?(choice: Choice, query: string): boolean;
  onquery?(query: string): void;
}

export interface Choice {
  value: string;
  label: string;
  detail?: string;
  hint?: string;
  title?: string;
  disabled?: boolean;
  searchText?: string;
}

export interface ChoiceGroup {
  label?: string;
  search?: ChoiceSearch;
  choices: Choice[];
}
/* eslint-enable @stylistic/key-spacing */
</script>

<script lang="ts">
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import check from "@iconify-icons/lucide/check";
import chevronDown from "@iconify-icons/lucide/chevron-down";
import { type Snippet, tick } from "svelte";
import Button from "./button.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  id: string;
  label: string;
  value: string;
  groups: ChoiceGroup[];
  search?: ChoiceSearch;
  placeholder?: string;
  disabled?: boolean;
  title?: string;
  class?: string;
  minMenuWidth?: number;
  align?: "start" | "end";
  iconOnly?: boolean | "quiet";
  actionMenu?: boolean;
  portalMenu?: boolean;
  displayValue?: string;
  icon?: Snippet;
  optionIcon?: Snippet<[Choice]>;
  reload?: {
    label: string;
    loading: boolean;
    run(): void;
  };
  loadMore?(): void;
  keepOpenOn?: string;
  onopen?(): void;
  trigger?: HTMLButtonElement;
  onselect(value: string): void;
}
/* eslint-enable @stylistic/key-spacing */

let {
  id, label, value, groups, search, placeholder = "", disabled = false, title, class: classes,
  minMenuWidth = 0, align, iconOnly = false, actionMenu = false, portalMenu = false, displayValue,
  icon, optionIcon, reload, loadMore, keepOpenOn, onopen, trigger = $bindable(), onselect,
}: Properties = $props();
const selected = $derived(groups.flatMap(group => group.choices).find(choice => choice.value === value));
const searchGroup = $derived(groups.find(group => group.search));
const searchConfig = $derived(search ?? searchGroup?.search);
const popupRole = $derived.by(() => {
  if (actionMenu) return "menu";
  return searchConfig ? "dialog" : "listbox";
});
const descriptionIds = $derived(searchConfig && selected?.detail ? `${ id }-value ${ id }-detail` : `${ id }-value`);
let root: HTMLDivElement;
let menu: HTMLDivElement;
let searchInput: HTMLInputElement | undefined = $state();
let reloadButton: HTMLButtonElement | undefined = $state();
let moreButton: HTMLButtonElement | undefined = $state();
let open = $state(false);
let left = $state(0);
let top = $state(0);
let width = $state(0);
let maxHeight = $state(0);
let query = $state("");
const normalizedQuery = $derived(query.trim().toLocaleLowerCase());
function matchesQuery(choice: Choice): boolean {
  if (search?.matches) return search.matches(choice, normalizedQuery);
  return [choice.label, choice.searchText].some(text => text?.toLocaleLowerCase().includes(normalizedQuery));
}
const matches = $derived(searchGroup?.choices.filter(matchesQuery) ?? []);
const matchingGroups = $derived.by(() => {
  const filtered = groups.map(group => ({
    ...group,
    choices: group.choices.filter(matchesQuery),
  }));
  return filtered.filter(group => group.choices.length > 0);
});
let typeaheadBuffer = "";
let lastKey = 0;

function position(): void {
  if (!open || !trigger) return;

  const rect = trigger.getBoundingClientRect();
  const margin = 8;
  const gap = 4;
  const maxMenuHeight = 320;
  const below = globalThis.innerHeight - rect.bottom - gap - margin;
  const above = rect.top - gap - margin;
  const availableWidth = globalThis.innerWidth - margin - margin;
  width = Math.min(Math.max(rect.width, minMenuWidth), availableWidth);
  const alignment = align ?? (searchConfig ? "end" : "start");
  const anchor = alignment === "end" ? rect.right - width : rect.left;
  left = Math.max(margin, Math.min(anchor, globalThis.innerWidth - width - margin));
  const available = Math.max(below, above);
  const limit = Math.min(maxMenuHeight, Math.max(0, available));
  maxHeight = limit;
  top = below < Math.min(menu.scrollHeight, limit) && above > below
    ? rect.top - gap - Math.min(menu.scrollHeight, limit)
    : rect.bottom + gap;
}

function setQuery(next: string): void {
  if (query === next) return;
  query = next;
  search?.onquery?.(next.trim());
}

function close(returnFocus = false): void {
  open = false;
  setQuery("");
  typeaheadBuffer = "";
  if (returnFocus) trigger?.focus({ preventScroll: true });
}

function dismissOutside(target: EventTarget | null): void {
  if (!open || !(target instanceof globalThis.Node) || root.contains(target) || menu.contains(target)) return;
  if (keepOpenOn && target instanceof globalThis.Element && target.closest(keepOpenOn)) return;
  close();
}

function mountMenu(node: HTMLDivElement): { destroy(): void; } | undefined {
  if (!portalMenu) return;

  // Escape the positioned and clipped ancestors of a picker in a diff header.
  node.ownerDocument.body.append(node);
  return { destroy: () => node.remove() };
}

function options(): HTMLButtonElement[] {
  return [...menu.querySelectorAll<HTMLButtonElement>("button.ui-picker-option:not(:disabled)")];
}

async function show(): Promise<void> {
  if (disabled) return;

  open = true;
  onopen?.();
  await tick();
  if (!open) return;

  position();
  if (searchInput) {
    searchInput.focus();
    return;
  }

  const items = options();
  const current = items.find(item => item.value === value) ?? items[0];
  current?.focus({ preventScroll: true });
  current?.scrollIntoView({ block: "nearest" });
}

function choose(next: string): void {
  if (disabled || !open) return;

  close(true);
  onselect(next);
}

async function navigate(event: KeyboardEvent): Promise<void> {
  if (disabled || event.isComposing) return;

  const { key } = event;
  const typeahead = key.length === 1 && key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey;
  if (!open) {
    const arrow = key === "ArrowDown" || key === "ArrowUp";
    if (!arrow && key !== "Home" && key !== "End" && !typeahead) return;

    event.preventDefault();
    await show();
    if (!open || arrow) return;
    if (searchInput && typeahead) {
      setQuery(key);
      return;
    }
  }
  if (event.key === "Escape") {
    event.preventDefault();
    close(true);
    return;
  }
  if (event.key === "Tab") {
    const controls = [searchInput, reloadButton, moreButton].filter(Boolean);
    const current = controls.indexOf(event.target as HTMLButtonElement | HTMLInputElement);
    const next = controls[event.shiftKey ? current - 1 : Math.max(1, current + 1)];
    if (next) {
      event.preventDefault();
      next.focus();
    } else {
      close(true);
    }
    return;
  }
  const firstMatch = menu.querySelector<HTMLButtonElement>("[data-search-results] [role=option]");
  if (event.target === searchInput) {
    if (search && key === "Enter") {
      event.preventDefault();
      firstMatch?.click();
      return;
    }
    if (key !== "ArrowDown" && key !== "ArrowUp") return;

    event.preventDefault();
    (key === "ArrowDown" ? firstMatch ?? options()[0] : options()[0])?.focus();
    return;
  }

  const items = options();
  const current = items.findIndex(item => item.matches(":focus"));
  const intoSearch = key === "ArrowDown" ? !search && current === 0 : key === "ArrowUp" && event.target === firstMatch;
  if (searchInput && intoSearch) {
    event.preventDefault();
    searchInput.focus();
    return;
  }
  let next = {
    ArrowDown: (current + 1) % items.length,
    ArrowUp  : (current + items.length - 1) % items.length,
    Home     : 0,
    End      : items.length - 1,
  }[event.key];
  if (typeahead) {
    const typeaheadDelay = 500;
    const now = Date.now();
    const character = key.toLocaleLowerCase();
    typeaheadBuffer = now - lastKey > typeaheadDelay ? character : typeaheadBuffer + character;
    lastKey = now;
    const prefix = [...typeaheadBuffer].every(item => item === character) ? character : typeaheadBuffer;
    const start = prefix.length === 1 ? current + 1 : Math.max(current, 0);
    const ordered = [...items.slice(start), ...items.slice(0, start)];
    const match = ordered.find(item => item.dataset.label?.startsWith(prefix));
    next = match ? items.indexOf(match) : -1;
  }
  if (typeof next !== "number" || items.length === 0) return;

  event.preventDefault();
  items[next]?.focus({ preventScroll: true });
  items[next]?.scrollIntoView({ block: "nearest" });
}

$effect(() => {
  if (disabled) close();
});
</script>

{#snippet choiceButtons(choices: Choice[], standalone = false)}
  {#each choices as choice (choice.value)}
    {@const attributes = standalone ? { "aria-pressed": choice.value === value } : { role: "option", "aria-selected": choice.value === value }}
    <button class="ui-picker-option" type="button" tabindex="-1" value={choice.value} disabled={choice.disabled}
      {...actionMenu ? { role: "menuitem" } : attributes}
      data-label={choice.label.toLocaleLowerCase()} title={choice.title ?? choice.label}
      onkeydown={navigate} onclick={() => choose(choice.value)}>
      {@render optionIcon?.(choice)}
      <span class="ui-picker-option-text">
        <span class="ui-picker-option-label">
          <span class={searchConfig ? "wrap-anywhere" : "truncate"}>{choice.label}</span>
          {#if choice.hint}<span class="ui-picker-hint">{choice.hint}</span>{/if}
        </span>
        {#if choice.detail}
          <small class={searchConfig ? "block font-mono text-[0.82rem] wrap-anywhere text-muted" : "ui-picker-detail"}>{choice.detail}</small>
        {/if}
      </span>
      {#if !actionMenu && choice.value === value}
        <Icon icon={check} class="ui-icon ui-picker-check" aria-hidden="true" />
      {/if}
    </button>
  {/each}
{/snippet}

{#snippet searchField(config: ChoiceSearch)}
  <input class="ui-input m-0.5 mb-1 shrink-0" type="search" tabindex="-1" placeholder={`${ config.label }…`}
    aria-label={config.label} bind:this={searchInput} bind:value={() => query, setQuery} onkeydown={navigate} />
{/snippet}

<svelte:window onpointerdown={event => dismissOutside(event.target)} onresize={position} />
<svelte:document onscrollcapture={(event) => {
  if (event.target !== menu) position();
}} />

<div class={["ui-picker", classes]} bind:this={root} role="group" aria-label={label}
  onfocusout={event => {
    // Some webviews blur a button without reporting the option being pressed.
    dismissOutside(event.relatedTarget);
  }}>
  <Button {id} variant={iconOnly === "quiet" ? "quiet" : iconOnly ? "icon" : "default"} class={iconOnly ? "" : "ui-picker-trigger"} aria-label={label}
    aria-haspopup={popupRole} aria-expanded={open} aria-controls={`${ id }-options`}
    tabindex={disabled ? -1 : 0} aria-describedby={iconOnly ? undefined : descriptionIds} aria-disabled={disabled}
    title={title ?? (searchConfig ? selected?.title : undefined)} bind:element={trigger}
    onkeydown={navigate} onclick={() => { if (open) close(true); else void show(); }}>
    {@render icon?.()}
    {#if !iconOnly}<span id={`${ id }-value`} class="ui-picker-value">{displayValue ?? selected?.label ?? placeholder}</span>{/if}
    {#if !iconOnly || !icon}<Icon icon={chevronDown} class={["ui-icon ui-picker-chevron", open && "rotate-180"]} aria-hidden="true" />{/if}
  </Button>
  {#if searchConfig && selected?.detail}<span id={`${ id }-detail`} hidden>{selected.detail}</span>{/if}
  <div id={`${ id }-options`} class={["ui-picker-menu", open && searchConfig && "flex flex-col"]}
    role={popupRole} aria-label={label} hidden={!open} bind:this={menu}
    use:mountMenu onfocusout={portalMenu ? event => dismissOutside(event.relatedTarget) : undefined}
    style:left={`${ left }px`} style:top={`${ top }px`} style:width={`${ width }px`} style:max-height={`${ maxHeight }px`}>
    {#if search}
      {@render searchField(search)}
      {#if matchingGroups.length}
        <div class="min-h-7 overflow-auto overscroll-contain" role="listbox" aria-label={label} data-search-results>
          {#each matchingGroups as group (group.label)}
            <div role="group" aria-label={group.label ?? label} class="not-first:mt-1 not-first:border-bs not-first:border-divider">
              {#if group.label}<div class="ui-picker-group" aria-hidden="true">{group.label}</div>{/if}
              {@render choiceButtons(group.choices)}
            </div>
          {/each}
        </div>
      {:else}
        <p class="m-0 px-1.5 py-1 text-muted" role="status">{search.emptyMessage}</p>
      {/if}
      {#if reload || loadMore}
        <div class="mt-1 flex shrink-0 border-bs border-divider">
          {#if reload}
            <Button variant="text" class="grow" bind:element={reloadButton}
              aria-busy={reload.loading} aria-disabled={reload.loading} onclick={reload.run} onkeydown={navigate}>
              {reload.loading ? "Reloading…" : reload.label}
            </Button>
          {/if}
          {#if loadMore}
            <Button variant="text" bind:element={moreButton}
              aria-disabled={reload?.loading} onclick={loadMore} onkeydown={navigate}>Load more</Button>
          {/if}
        </div>
      {/if}
    {:else}
    {#each groups as group (group.label)}
      {#if group === searchGroup && group.search}
        <div class="mt-1 flex min-h-0 flex-col border-bs border-divider">
          <div class="ui-picker-group shrink-0" aria-hidden="true">{group.label}</div>
          {@render searchField(group.search)}
          {#if matches.length > 0}
            <div class="min-h-7 overflow-auto overscroll-contain" role="listbox" aria-label={group.label} data-search-results>
              {@render choiceButtons(matches)}
            </div>
          {:else}
            <p class="m-0 px-1.5 py-1 text-muted" role="status">{group.search.emptyMessage}</p>
          {/if}
        </div>
      {:else}
        <div class="shrink-0" role="group" aria-label={group.label ?? label}>
          {#if group.label}<div class="ui-picker-group" aria-hidden="true">{group.label}</div>{/if}
          {@render choiceButtons(group.choices, Boolean(searchGroup))}
        </div>
      {/if}
    {/each}
    {/if}
  </div>
</div>
