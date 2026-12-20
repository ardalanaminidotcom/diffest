<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import chevronDown from "@iconify-icons/lucide/chevron-down";
import chevronRight from "@iconify-icons/lucide/chevron-right";
import ellipsis from "@iconify-icons/lucide/ellipsis";
import fileText from "@iconify-icons/lucide/file-text";
import gripVertical from "@iconify-icons/lucide/grip-vertical";
import { tick, untrack } from "svelte";
import { SvelteSet } from "svelte/reactivity";
import {
  type CategoryRule,
  type CategoryRuleDraft,
  type FileCategory,
  type RuleSettings,
  builtInCategories,
} from "./category-settings.js";
import Button from "./ui/button.svelte";
import Picker, { type Choice } from "./ui/picker.svelte";

interface Properties {
  scope: string;
  parent: string;
  tier: RuleSettings;
  initialDraft: CategoryRuleDraft | null;
  ondraft(draft: CategoryRuleDraft | null): void;
  refresh(): void;
  save(version: string, rules: CategoryRule[] | null, groups: FileCategory[] | null): Promise<void>;
  onglobal(): void;
}

let { scope, parent, tier, initialDraft, ondraft, refresh, save, onglobal }: Properties = $props();
let draft = $state(untrack(() => initialDraft));
let saving = $state(false);
let error = $state("");
let announcement = $state("");
let view = $state<"groups" | "order">("groups");
let form: HTMLFormElement | null = null;
let name = $state("");
let nameError = $state("");
interface GroupNameEdit {
  kind: "category" | "subcategory" | "rename";
  group?: FileCategory;
}
let naming = $state<GroupNameEdit | null>(null);
let deleting = $state<FileCategory | null>(null);
let deleteTrigger: HTMLElement | null = null;
let dragSource = $state<number | null>(null);
interface DropTarget {
  index: number;
  after: boolean;
}
let dropTarget = $state<DropTarget | null>(null);
let expanded = $state<SvelteSet<string> | null>(null);

const rules = $derived(draft?.rules ?? tier.rules);
const changed = $derived(draft !== null && draft.version !== tier.version);
const outline = $derived.by(() => {
  const groups = new Map<string, Map<string | null, number[]>>();
  const definitions = draft?.groups ?? tier.groups ?? [];
  for (const { category, subcategory } of [...definitions, ...rules]) {
    const children = groups.get(category) ?? new Map<string | null, number[]>([[null, []]]);
    if (!children.has(subcategory)) children.set(subcategory, []);
    groups.set(category, children);
  }
  for (const category of builtInCategories) if (!groups.has(category)) groups.set(category, new Map([[null, []]]));

  for (const [index, rule] of rules.entries()) {
    const positions = groups.get(rule.category)?.get(rule.subcategory);
    positions?.push(index);
  }

  return groups;
});
const draftGroups = $derived([...outline].flatMap(([category, children]) => [...children.keys()].map(subcategory => ({
  category,
  subcategory,
}))));
const firstCategory = $derived(rules[0]?.category ?? outline.keys().next().value);
const order = $derived(rules.map((_, index) => index));
const formId = $props.id();
const hasEmptyPattern = $derived(rules.some(rule => !rule.glob.trim()));

function same(left: FileCategory | undefined | null, right: FileCategory): boolean {
  return left?.category === right.category && left.subcategory === right.subcategory;
}

function protectedGroup(group: FileCategory): boolean {
  return group.subcategory === null && builtInCategories.has(group.category);
}

function affects(owner: FileCategory, group: FileCategory): boolean {
  return owner.category === group.category && (group.subcategory === null || owner.subcategory === group.subcategory);
}

function patternCount(count: number): string {
  return `${ count } ${ count === 1 ? "pattern" : "patterns" }`;
}

function edit(): void {
  expanded ??= new SvelteSet(firstCategory ? [firstCategory] : []);
  draft = {
    rules: rules.map(rule => ({ ...rule })),
    groups: draftGroups.map(group => ({ ...group })),
    version: tier.version,
  };
  ondraft(draft);
  error = "";
  void tick().then(() => form?.querySelector<HTMLButtonElement>("button[type=submit]")?.focus());
}

function endGroupAction(): void {
  naming = null;
  deleting = null;
  deleteTrigger = null;
  nameError = "";
}

function toggle(category: string): void {
  endGroupAction();
  expanded ??= new SvelteSet(firstCategory ? [firstCategory] : []);
  if (!expanded.delete(category)) expanded.add(category);
}

function discard(): void {
  draft = null;
  ondraft(null);
  endGroupAction();
  error = "";
  refresh();
}

async function startName(kind: NonNullable<typeof naming>["kind"], group?: FileCategory): Promise<void> {
  endGroupAction();
  naming = {
    kind,
    group,
  };
  name = kind === "rename" && group ? group.subcategory ?? group.category : "";
  await tick();
  form?.querySelector<HTMLInputElement>("input[name=group-name]")?.focus();
}

function saveName(): void {
  if (!draft || !naming) return;

  const { kind, group } = naming;
  const value = name.trim();
  const renamingCategory = kind === "rename" && group?.subcategory === null;
  const editingCategory = kind === "category" || renamingCategory;
  const category = editingCategory ? value : group!.category;
  const subcategory = editingCategory ? null : value;
  if (!value) {
    nameError = "Enter a name.";
    return;
  }
  const nextGroup = {
    category,
    subcategory,
  };
  if (same(group, nextGroup) && kind === "rename") {
    endGroupAction();
    return;
  }
  const siblings = editingCategory ? outline.keys() : outline.get(category)?.keys() ?? [];
  const original = kind === "rename" ? group?.subcategory ?? group?.category : null;
  if ([...siblings].some(sibling => sibling !== original && sibling?.toLowerCase() === value.toLowerCase())) {
    nameError = "This name is already in use.";
    return;
  }

  if (kind === "rename" && group) {
    const rename = <Group extends FileCategory>(item: Group): Group => {
      if (!affects(item, group)) return item;

      return {
        ...item,
        category,
        subcategory: editingCategory ? item.subcategory : subcategory,
      };
    };
    draft.groups = draft.groups.map(rename);
    draft.rules = draft.rules.map(rename);
  } else {
    draft.groups.push(nextGroup);
  }
  expanded ??= new SvelteSet(firstCategory ? [firstCategory] : []);
  if (editingCategory && group) expanded.delete(group.category);
  expanded.add(category);
  endGroupAction();
}

async function askDelete(group: FileCategory, triggerId: string): Promise<void> {
  if (protectedGroup(group)) return;

  endGroupAction();
  deleteTrigger = form?.querySelector<HTMLElement>(`[id="${ triggerId }"]`) ?? null;
  deleting = group;
  await tick();
  form?.querySelector<HTMLButtonElement>("[data-cancel-delete]")?.focus();
}

function cancelDelete(): void {
  const trigger = deleteTrigger;
  endGroupAction();
  trigger?.focus();
}

function onDeleteKey(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;

  event.preventDefault();
  cancelDelete();
}

function deleteGroup(group: FileCategory): void {
  if (!draft || !same(deleting, group) || protectedGroup(group)) return;

  const categories = [...outline.keys()];
  const index = categories.indexOf(group.category);
  const neighbor = group.subcategory === null ? categories[index + 1] ?? categories[index - 1] : group.category;
  draft.groups = draft.groups.filter(owner => !affects(owner, group));
  draft.rules = draft.rules.filter(rule => !affects(rule, group));
  if (group.subcategory === null) expanded?.delete(group.category);
  endGroupAction();
  announcement = `${ group.subcategory ?? group.category } deleted.`;
  void tick().then(() => {
    const disclosure = [...form?.querySelectorAll<HTMLButtonElement>("button[data-category-toggle]") ?? []]
      .find(button => button.dataset.categoryToggle === neighbor);
    disclosure?.focus();
  });
}

async function addPattern(group: FileCategory, positions: number[]): Promise<void> {
  if (!draft) return;

  const index = positions.length > 0 ? positions.at(-1)! + 1 : draft.rules.length;
  draft.rules.splice(index, 0, {
    ...group,
    glob: "",
  });
  await tick();
  form?.querySelector<HTMLInputElement>(`input[data-pattern="${ index }"]`)?.focus();
}

async function move(positions: number[], source: number, { index: target, after }: DropTarget): Promise<void> {
  if (!draft || source === target || !positions.includes(source) || !positions.includes(target)) return;

  const from = positions.indexOf(source);
  const to = positions.indexOf(target);
  const destination = to - Number(from < to) + Number(after);
  if (from === destination) return;

  const reordered = positions.map(index => draft!.rules[index]);
  const [moving] = reordered.splice(from, 1);
  reordered.splice(destination, 0, moving);
  const next = [...draft.rules];
  for (const [index, position] of positions.entries()) next[position] = reordered[index];
  draft.rules = next;
  announcement = `Pattern moved to position ${ destination + 1 } of ${ positions.length }.`;
  await tick();
  form?.querySelector<HTMLButtonElement>(`button[data-grip="${ positions[destination] }"]`)?.focus();
}

function clearDrag(): void {
  dragSource = null;
  dropTarget = null;
}

function dragOver(event: DragEvent & { currentTarget: HTMLLIElement; }, positions: number[], index: number): void {
  if (dragSource === null || index === dragSource || !positions.includes(dragSource)) return;

  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  const bounds = event.currentTarget.getBoundingClientRect();
  const distanceFromStart = event.clientY - bounds.top;
  const distanceFromEnd = bounds.bottom - event.clientY;
  dropTarget = {
    index,
    after: distanceFromStart >= distanceFromEnd,
  };
}

async function persist(
  version: string,
  nextRules: CategoryRule[] | null,
  groups: FileCategory[] | null,
): Promise<void> {
  saving = true;
  error = "";
  try {
    await save(version, nextRules, groups);
    draft = null;
    ondraft(null);
    endGroupAction();
  } catch (error_) {
    error = String(error_);
  } finally {
    saving = false;
  }
}

function submit(event: SubmitEvent): void {
  event.preventDefault();
  if (!draft?.version || changed || saving) return;

  if (naming) {
    saveName();
    return;
  }
  if (hasEmptyPattern) {
    error = "Enter a glob for every pattern before saving.";
    return;
  }
  if (deleting) return;

  // Rules already identify their groups. Store definitions only for groups without rules.
  const currentDraft = draft;
  const emptyGroups = draft.groups.filter(group => !protectedGroup(group)
    && !currentDraft.rules.some(rule => affects(rule, group)));
  void persist(draft.version, $state.snapshot(draft.rules), $state.snapshot(emptyGroups));
}
</script>

{#snippet actions(id: string, label: string, choices: Choice[], select: (action: string) => void)}
  <div class="category-actions flex-none">
    <Picker {id} {label} value="" groups={[{ choices }]} minMenuWidth={152} iconOnly actionMenu onselect={select}>
      {#snippet icon()}<Icon icon={ellipsis} class="ui-icon" aria-hidden="true" />{/snippet}
    </Picker>
  </div>
{/snippet}

{#snippet groupMenu(group: FileCategory)}
  {@const label = group.subcategory === null ? "category" : "subcategory"}
  {@const id = `${ formId }-group-${ encodeURIComponent(group.category) }/${ encodeURIComponent(group.subcategory ?? "") }`}
  {@render actions(id, `Actions for ${ group.subcategory ?? group.category }`, [
    { value: "rename", label: `Rename ${ label }` },
    { value: "delete", label: `Delete ${ label }…` },
  ], (action) => {
    if (action === "rename") void startName("rename", group);
    else void askDelete(group, id);
  })}
{/snippet}

{#snippet nameEditor()}
  <div class="my-2 flex flex-wrap items-center gap-1">
    <input class="ui-input min-w-24 flex-1" name="group-name"
      aria-label={naming?.kind === "category" || (naming?.kind === "rename" && naming.group?.subcategory === null) ? "Category name" : "Subcategory name"}
      placeholder="Name" bind:value={name} oninput={() => nameError = ""} onkeydown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          endGroupAction();
        } else if (event.key === "Enter") {
          event.preventDefault();
          saveName();
        }
      }} />
    <Button variant="primary" onclick={saveName}>{naming?.kind === "rename" ? "Done" : "Add"}</Button>
    <Button variant="row" onclick={endGroupAction}>Cancel</Button>
  </div>
  {#if nameError}<p class="my-1 text-removed-ink" role="alert">{nameError}</p>{/if}
{/snippet}

{#snippet deleteConfirmation(group: FileCategory, count: number, subcategories: number)}
  {@const effects = [
    ...(subcategories ? [`${ subcategories } ${ subcategories === 1 ? "subcategory" : "subcategories" }`] : []),
    ...(count ? [patternCount(count)] : []),
  ]}
  <section class="my-2 rounded-md bg-toolbar p-3" aria-labelledby="delete-group-title">
    <h3 id="delete-group-title" class="m-0 text-[0.95rem]">Delete {group.subcategory ?? group.category}?</h3>
    {#if effects.length}<p class="my-1 text-muted">This also deletes {effects.join(" and ")}.</p>{/if}
    <div class="mbs-2 flex flex-wrap justify-end gap-1">
      <Button variant="row" data-cancel-delete onkeydown={onDeleteKey} onclick={cancelDelete}>Cancel</Button>
      <Button class="bg-removed text-removed-ink" onkeydown={onDeleteKey} onclick={() => deleteGroup(group)}>
        Delete {group.subcategory === null ? "category" : "subcategory"}
      </Button>
    </div>
  </section>
{/snippet}

{#snippet patterns(positions: number[], flat: boolean)}
  {#if positions.length}
    <ol class={["my-1 grid grid-cols-1 list-none p-0", flat ? "gap-[4px]" : "gap-0.5"]} aria-label={flat ? "Rules in match order" : "Patterns"}>
      {#each positions as index, offset (rules[index])}
        {@const rule = rules[index]}
        <li class={["pattern-row", dropTarget?.index === index && (dropTarget.after ? "drop-after" : "drop-before")]}
          ondragover={event => dragOver(event, positions, index)}
          ondragleave={(event) => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) dropTarget = null;
          }}
          ondrop={(event) => {
            if (dropTarget?.index !== index || dragSource === null) return;

            event.preventDefault();
            void move(positions, dragSource, dropTarget);
            clearDrag();
          }}>
          {#if draft}
            <Button variant="quiet" class="grip" aria-label={`Reorder ${ rule.glob || "new pattern" }`}
              title="Drag to reorder. Press Alt + Up or Down to move using the keyboard."
              draggable="true" data-grip={index}
              ondragstart={(event) => {
                dragSource = index;
                if (event.dataTransfer) {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", String(index));
                }
              }}
              ondragend={clearDrag}
              onkeydown={(event) => {
                if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;

                event.preventDefault();
                const after = event.key === "ArrowDown";
                void move(positions, index, { index: positions[offset + (after ? 1 : -1)], after });
              }}>
              <Icon icon={gripVertical} class="ui-icon" aria-hidden="true" />
            </Button>
          {/if}
          <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
            {#if flat}<span class="min-w-5 text-end text-muted tabular-nums">{offset + 1}</span>{/if}
            {#if draft}
              <input class="ui-input min-w-[min(8rem,100%)] flex-1 font-mono" name="glob" data-pattern={index}
                aria-label={`Pattern ${ index + 1 } for ${ rule.subcategory ?? rule.category }`} spellcheck="false"
                placeholder="e.g. **/*.md" bind:value={rule.glob} />
            {:else}
              <code class="wrap-anywhere">{rule.glob}</code>
            {/if}
            {#if flat}
              <span class="ms-auto w-[70px] ps-[4px] pe-[6px] text-muted wrap-anywhere">{rule.category}{rule.subcategory ? ` / ${ rule.subcategory }` : ""}</span>
            {/if}
          </div>
          {#if draft}
            {@render actions(`${ formId }-pattern-${ index }`, `Actions for pattern ${ index + 1 }`, [
              { value: "up", label: "Move up", disabled: offset === 0 },
              { value: "down", label: "Move down", disabled: offset === positions.length - 1 },
              { value: "delete", label: "Remove pattern" },
            ], (action) => {
              if (action === "delete") draft?.rules.splice(index, 1);
              else {
                const after = action === "down";
                void move(positions, index, { index: positions[offset + (after ? 1 : -1)], after });
              }
            })}
          {/if}
        </li>
      {/each}
    </ol>
  {:else}
    <p class="my-1 text-muted">{flat ? "No patterns yet." : "No direct patterns."}</p>
  {/if}
{/snippet}

{#snippet patternGroup(group: FileCategory, positions: number[])}
  <div class="flex flex-wrap items-center gap-1">
    <h3 class="m-0 min-w-0 flex-1 text-[0.95rem] wrap-anywhere">{group.subcategory ?? "Direct patterns"}</h3>
    {#if draft}
      <Button variant="text" onclick={() => addPattern(group, positions)}>+ Pattern</Button>
      {#if group.subcategory !== null}{@render groupMenu(group)}{/if}
    {/if}
  </div>
  {#if naming?.kind === "rename" && group.subcategory !== null && same(naming.group, group)}{@render nameEditor()}{/if}
  {#if group.subcategory !== null && same(deleting, group)}
    {@render deleteConfirmation(group, positions.length, 0)}
  {/if}
  {@render patterns(positions, false)}
{/snippet}

<form class="mbs-[1.2rem]" aria-label={scope + " category rules"} bind:this={form} onsubmit={submit}>
  <div class="mbe-3 flex flex-wrap items-center justify-between gap-2">
    <span class="text-muted">{tier.custom ? "Custom rules" : scope === "Project" ? "Inherited from Global" : "Built-in rules"}</span>
    {#if draft}
      <div class="flex flex-wrap items-center gap-1">
        <Button variant="row" disabled={saving} onclick={discard}>Discard edits</Button>
        <Button variant="primary" type="submit" disabled={changed || saving || !!naming || !!deleting}>Save rules</Button>
      </div>
    {:else}
      <Button variant="primary" disabled={saving || !tier.version} onclick={edit}>
        {tier.custom ? "Edit rules" : "Customize rules"}
      </Button>
    {/if}
  </div>
  {#if changed}
    <p class="my-2 text-removed-ink" role="alert">Settings changed on disk. Discard edits to load the file.</p>
  {:else if error}
    <p class="my-2 text-removed-ink wrap-anywhere" role="alert">{error}</p>
  {/if}
  <p class="sr-only" role="status">{announcement}</p>
  <fieldset class="m-0 min-w-0 border-0 p-0" disabled={saving}>
    <div class="ui-segmented mbe-[10px]" role="group" aria-label="File category views">
      <Button variant="segment" aria-pressed={view === "groups"} onclick={() => { view = "groups"; endGroupAction(); }}>Categories</Button>
      <Button variant="segment" aria-pressed={view === "order"} onclick={() => { view = "order"; endGroupAction(); }}>Match order</Button>
    </div>
    {#if view === "order"}
      <p class="mbs-0 mbe-2 text-muted">The first matching pattern wins. Unmatched files go to Source.</p>
      {@render patterns(order, true)}
    {:else}
      {#if draft}
        <p class="mbs-0 mbe-3 text-muted">Drag to reorder within a group. Use Match order to set priority across groups.</p>
      {/if}
      <div class="grid gap-2">
        {#each outline as [category, children] (category)}
          {@const group = { category, subcategory: null }}
          {@const open = expanded ? expanded.has(category) : firstCategory === category}
          {@const count = [...children.values()].reduce((total, positions) => total + positions.length, 0)}
          {@const metadata = `${ formId }-${ encodeURIComponent(category) }`}
          <section>
            <div class={[
              "flex min-w-0 items-center rounded-(--ui-control-radius) motion-safe:transition-[background-color,box-shadow]",
              open ? "bg-selection inset-ring inset-ring-selection-border" : "bg-toolbar hover:bg-hover",
            ]}>
              <Button variant="row" class={["flex min-w-0 flex-1 items-center gap-2 border-transparent bg-transparent pe-[11px]",
                draft && "only:pe-[43px]"]} aria-label={category}
                aria-describedby={protectedGroup(group) ? `${ metadata }-built-in ${ metadata }-count` : `${ metadata }-count`}
                aria-expanded={open} data-category-toggle={category} onclick={() => toggle(category)}>
                <Icon icon={open ? chevronDown : chevronRight} class="ui-icon" aria-hidden="true" />
                <span class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 wrap-anywhere">
                  {category}
                  {#if protectedGroup(group)}
                    <small id={`${ metadata }-built-in`} class="rounded-sm bg-group px-1.5 py-0.5 font-normal text-muted"
                      title="Built-in categories cannot be renamed or deleted.">Built in</small>
                  {/if}
                </span>
                <small id={`${ metadata }-count`} class="text-muted">{patternCount(count)}</small>
              </Button>
              {#if draft && !protectedGroup(group)}{@render groupMenu(group)}{/if}
            </div>
            {#if naming?.kind === "rename" && same(naming.group, group)}{@render nameEditor()}{/if}
            {#if same(deleting, group)}{@render deleteConfirmation(group, count, children.size - 1)}{/if}
            {#if open}
              <div class="pbe-2 pbs-1 ps-4 compact:ps-2">
                {@render patternGroup(group, children.get(null) ?? [])}
                {#if children.size > 1 || draft}
                  <div class="mbs-2 grid gap-2 border-s border-divider ps-3 compact:ps-2">
                    {#each children as [subcategory, positions] (subcategory)}
                      {#if subcategory !== null}
                        <section>{@render patternGroup({ category, subcategory }, positions)}</section>
                      {/if}
                    {/each}
                    {#if draft}
                      <Button variant="text" class="justify-self-start" onclick={() => startName("subcategory", group)}>+ Subcategory</Button>
                      {#if naming?.kind === "subcategory" && same(naming.group, group)}{@render nameEditor()}{/if}
                    {/if}
                  </div>
                {/if}
              </div>
            {/if}
          </section>
        {/each}
      </div>
      {#if draft}
        <Button variant="text" class="mbs-1" onclick={() => startName("category")}>+ Category</Button>
        {#if naming?.kind === "category"}{@render nameEditor()}{/if}
      {/if}
    {/if}
  </fieldset>
  {#if !draft}
    {#if tier.custom}
      <Button variant="text" class="mbs-2" disabled={saving || !tier.version}
        onclick={() => tier.version && persist(tier.version, null, null)}>Reset to {parent} rules</Button>
    {:else if scope === "Project"}
      <p class="my-2 text-muted">
        Uses Global rules across this project's worktrees.
        <Button variant="text" onclick={onglobal}>View Global rules</Button>
      </p>
    {/if}
  {/if}
  <p class="mbs-5 mbe-2 flex items-start gap-[0.4rem] text-[0.82rem] text-muted">
    <Icon icon={fileText} class="size-[0.95rem] flex-none" aria-hidden="true" />
    <code class="wrap-anywhere">{tier.path}</code>
  </p>
</form>

<style>
  .pattern-row {
    display: flex;
    position: relative;
    align-items: center;
    gap: 0.25rem;
    min-height: 2rem;
    border-radius: var(--ui-control-radius);
  }

  .pattern-row:focus-within,
  .pattern-row:hover {
    background: var(--ui-hover);
  }

  .pattern-row :global(.grip) {
    cursor: grab;
    color: var(--ui-muted);
  }

  .pattern-row.drop-before::before,
  .pattern-row.drop-after::after {
    content: "";
    position: absolute;
    inset-inline: 0;
    height: 2px;
    background: var(--ui-accent);
    pointer-events: none;
  }

  .drop-before::before { inset-block-start: -1px; }
  .drop-after::after { inset-block-end: -1px; }

  .category-actions :global(.ui-button-icon) {
    border-color: transparent;
    background: transparent;
    box-shadow: none;
    color: var(--ui-muted);
  }

  .category-actions :global(.ui-button-icon:hover),
  .category-actions :global(.ui-button-icon[aria-expanded="true"]) {
    background: var(--ui-hover);
  }

  .category-actions :global(.ui-picker-chevron) { display: none; }
  .category-actions :global(.ui-picker-option[value="delete"]) { color: var(--ui-removed-ink); }
</style>
