<script module lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
export interface Choice {
  value: string;
  label: string;
  detail?: string;
  hint?: string;
  title?: string;
  disabled?: boolean;
}

export interface ChoiceGroup {
  label?: string;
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
  placeholder?: string;
  disabled?: boolean;
  title?: string;
  class?: string;
  minMenuWidth?: number;
  iconOnly?: boolean;
  actionMenu?: boolean;
  displayValue?: string;
  icon?: Snippet;
  trigger?: HTMLButtonElement;
  onselect(value: string): void;
}
/* eslint-enable @stylistic/key-spacing */

let {
  id, label, value, groups, placeholder = "", disabled = false, title, class: classes,
  minMenuWidth = 0, iconOnly = false, actionMenu = false, displayValue,
  icon, trigger = $bindable(), onselect,
}: Properties = $props();
const selected = $derived(groups.flatMap(group => group.choices).find(choice => choice.value === value));
let root: HTMLDivElement;
let menu: HTMLDivElement;
let open = $state(false);
let left = $state(0);
let top = $state(0);
let width = $state(0);
let maxHeight = $state(0);
let search = "";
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
  left = Math.max(margin, Math.min(rect.left, globalThis.innerWidth - width - margin));
  const available = Math.max(below, above);
  const limit = Math.min(maxMenuHeight, Math.max(0, available));
  maxHeight = limit;
  top = below < Math.min(menu.scrollHeight, limit) && above > below
    ? rect.top - gap - Math.min(menu.scrollHeight, limit)
    : rect.bottom + gap;
}

function close(returnFocus = false): void {
  open = false;
  search = "";
  if (returnFocus) trigger?.focus({ preventScroll: true });
}

function dismissOutside(event: PointerEvent): void {
  if (open && event.target instanceof globalThis.Node && !root.contains(event.target)) close();
}

function options(): HTMLButtonElement[] {
  return [...menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
}

async function show(): Promise<void> {
  if (disabled) return;

  open = true;
  await tick();
  if (!open) return;

  position();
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
  if (disabled) return;

  const { key } = event;
  const typeahead = key.length === 1 && key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey;
  if (!open) {
    const arrow = key === "ArrowDown" || key === "ArrowUp";
    if (!arrow && key !== "Home" && key !== "End" && !typeahead) return;

    event.preventDefault();
    await show();
    if (!open || arrow) return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    close(true);
    return;
  }
  if (event.key === "Tab") {
    close(true);
    return;
  }

  const items = options();
  const current = items.findIndex(item => item.matches(":focus"));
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
    search = now - lastKey > typeaheadDelay ? character : search + character;
    lastKey = now;
    const query = [...search].every(item => item === character) ? character : search;
    const start = query.length === 1 ? current + 1 : Math.max(current, 0);
    const ordered = [...items.slice(start), ...items.slice(0, start)];
    const match = ordered.find(item => item.dataset.label?.startsWith(query));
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

<svelte:window onpointerdown={dismissOutside} onresize={position} />
<svelte:document onscrollcapture={(event) => {
  if (event.target !== menu) position();
}} />

<div class={["ui-picker", classes]} bind:this={root} role="group" aria-label={label}
  onfocusout={event => {
    // Some webviews blur a button without reporting the option being pressed.
    if (event.relatedTarget instanceof globalThis.Node && !root.contains(event.relatedTarget)) close();
  }}>
  <Button {id} variant={iconOnly ? "icon" : "default"} class={iconOnly ? "" : "ui-picker-trigger"} aria-label={label}
    aria-haspopup={actionMenu ? "menu" : "listbox"} aria-expanded={open} aria-controls={`${ id }-options`}
    tabindex={disabled ? -1 : 0} aria-describedby={iconOnly ? undefined : `${ id }-value`} aria-disabled={disabled} {title} bind:element={trigger}
    onkeydown={navigate} onclick={() => { if (open) close(true); else void show(); }}>
    {@render icon?.()}
    {#if !iconOnly}<span id={`${ id }-value`} class="ui-picker-value">{displayValue ?? selected?.label ?? placeholder}</span>{/if}
    <Icon icon={chevronDown} class={["ui-icon ui-picker-chevron", open && "rotate-180"]} aria-hidden="true" />
  </Button>
  <div id={`${ id }-options`} class="ui-picker-menu" role={actionMenu ? "menu" : "listbox"} aria-label={label} hidden={!open} bind:this={menu}
    style:left={`${ left }px`} style:top={`${ top }px`} style:width={`${ width }px`} style:max-height={`${ maxHeight }px`}>
    {#each groups as group (group.label)}
      <div role="group" aria-label={group.label ?? label}>
        {#if group.label}<div class="ui-picker-group" aria-hidden="true">{group.label}</div>{/if}
        {#each group.choices as choice (choice.value)}
          <button class="ui-picker-option" type="button" role={actionMenu ? "menuitem" : "option"} tabindex="-1" value={choice.value} disabled={choice.disabled}
            data-label={choice.label.toLocaleLowerCase()} title={choice.title ?? choice.label} aria-selected={actionMenu ? undefined : choice.value === value}
            onkeydown={navigate} onclick={() => choose(choice.value)}>
            <span class="ui-picker-option-text">
              <span class="ui-picker-option-label">
                <span class="truncate">{choice.label}</span>
                {#if choice.hint}<span class="ui-picker-hint">{choice.hint}</span>{/if}
              </span>
              {#if choice.detail}<small class="ui-picker-detail">{choice.detail}</small>{/if}
            </span>
            {#if !actionMenu && choice.value === value}
              <Icon icon={check} class="ui-icon ui-picker-check" aria-hidden="true" />
            {/if}
          </button>
        {/each}
      </div>
    {/each}
  </div>
</div>
