<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import fileText from "@iconify-icons/lucide/file-text";
import { tick, untrack } from "svelte";
import {
  type CategoryRule,
  type CategoryRuleDraft,
  type RuleSettings,
  builtInCategories,
} from "./category-settings.js";
import Button from "./ui/button.svelte";
import Picker from "./ui/picker.svelte";

interface Properties {
  scope: string;
  parent: string;
  tier: RuleSettings;
  initialDraft: CategoryRuleDraft | null;
  ondraft(draft: CategoryRuleDraft | null): void;
  refresh(): void;
  save(version: string, rules: CategoryRule[] | null): Promise<void>;
  onglobal(): void;
}

let { scope, parent, tier, initialDraft, ondraft, refresh, save, onglobal }: Properties = $props();
let draft = $state(untrack(() => initialDraft));
let saving = $state(false);
let error = $state("");
let form: HTMLFormElement | null;
const groups = $derived.by(() => {
  const grouped: CategoryRule[][] = [];
  for (const rule of tier.rules) {
    const previous = grouped.at(-1);
    if (previous?.[0].category === rule.category) previous.push(rule);
    else grouped.push([rule]);
  }
  return grouped;
});
const changed = $derived(draft !== null && draft.version !== tier.version);

async function edit(): Promise<void> {
  draft = {
    rules: tier.rules.map(rule => ({
      ...rule,
      subcategory: rule.subcategory ?? "",
    })),
    version: tier.version,
  };
  ondraft(draft);
  error = "";
  await tick();
  form?.querySelector<HTMLInputElement>("input[name=glob]")?.focus();
}

async function addRule(): Promise<void> {
  draft?.rules.push({
    glob       : "",
    category   : "",
    subcategory: "",
  });
  await tick();
  form?.querySelector<HTMLInputElement>("li:last-child input[name=glob]")?.focus();
}

function discard(): void {
  draft = null;
  ondraft(null);
  error = "";
  refresh();
}

function move(index: number, destination: number): void {
  if (!draft) return;

  const [rule] = draft.rules.splice(index, 1);
  draft.rules.splice(destination, 0, rule);
}

function renameCategory(index: number, name: string): void {
  if (!draft || builtInCategories.has(draft.rules[index].category)) return;

  const first = draft.rules[index];
  const category = first.category;
  first.category = name;
  if (!category) return;

  for (const rule of draft.rules.slice(index + 1)) {
    if (rule.category !== category) break;

    rule.category = name;
  }
}

async function changeRuleCategory(index: number): Promise<void> {
  if (!draft || builtInCategories.has(draft.rules[index].category)) return;

  draft.rules[index].category = "";
  await tick();
  form?.querySelectorAll("ol > li")[index]?.querySelector<HTMLInputElement>(".category-name input")?.focus();
}

async function persist(version: string, rules: CategoryRule[] | null): Promise<void> {
  saving = true;
  error = "";
  try {
    await save(version, rules);
    draft = null;
    ondraft(null);
  } catch (error_) {
    error = String(error_);
  } finally {
    saving = false;
  }
}

function submit(event: SubmitEvent): void {
  event.preventDefault();
  if (draft?.version && !changed && !saving) {
    const rules = draft.rules.map(rule => ({
      glob       : rule.glob,
      category   : rule.category,
      subcategory: rule.subcategory?.trim() || null,
    }));
    void persist(draft.version, rules);
  }
}
const inputStyle = "ui-input block w-full";
const categoryChoices = [
  {
    choices: [...builtInCategories].map(label => ({
      label,
      value: label,
    })),
  },
];
const fieldLabel = "box-border w-[32%] pe-[0.35rem] text-[0.8rem] wrap-anywhere";
</script>

<form class="mbs-[1.35rem]" aria-label={scope + " category rules"} bind:this={form} onsubmit={submit}>
  <div class="mbe-[0.6rem] flex flex-wrap items-center justify-between gap-2">
    <div class="flex flex-wrap items-center gap-2">
      <h2 class="m-0 text-[0.95rem]">Category rules</h2>
      <span class="rounded-sm border border-divider px-[0.38rem] py-[0.08rem] text-[0.8rem] text-muted">{tier.custom ? "Custom rules" : scope === "Project" ? "Inherited from Global" : "Built-in rules"}</span>
    </div>
    {#if !draft}
      <Button variant="primary" disabled={saving || !tier.version} onclick={edit}>
        {tier.custom ? "Edit rules" : "Customize rules"}
      </Button>
    {/if}
  </div>
  {#if changed}
    <p class="my-2" role="alert">Settings changed on disk. Discard edits to load the file.</p>
  {:else if error}
    <p class="my-2" role="alert">{error}</p>
  {/if}
  {#if draft}
    <fieldset class="m-0 min-inline-0 border border-divider px-[0.8rem] py-[0.6rem]" disabled={saving}>
      <legend>Rules in match order</legend>
      <ol class="ps-6">
        {#each draft.rules as rule, index (index)}
          {@const startsCategory = !rule.category || draft.rules[index - 1]?.category !== rule.category}
          {@const builtIn = builtInCategories.has(rule.category)}
          <li class={["mbe-2", startsCategory && "not-first:border-bs not-first:border-divider not-first:pbs-[0.55rem]"]}>
            {#if startsCategory && builtIn}
              <p class="m-0 mbe-[0.35rem] block"><strong>{rule.category}</strong> <small class="ms-1 text-muted">Built-in</small></p>
            {:else if startsCategory}
              <div class="category-name mbe-1.5 max-w-64">
                <label for={`category-name-${ index }`} class="text-[0.8rem]">Category</label>
                <div class="flex items-center gap-1">
                  <input id={`category-name-${ index }`} class={inputStyle} value={rule.category} required
                    onchange={(event) => renameCategory(index, event.currentTarget.value)}
                    onkeydown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                    }} />
                  <Picker id={`category-suggestions-${ index }`} label="Built-in categories" value={rule.category}
                    groups={categoryChoices} disabled={saving} minMenuWidth={144} iconOnly onselect={value => renameCategory(index, value)} />
                </div>
              </div>
            {/if}
            <label class={[fieldLabel, "inline-block"]}>Glob <input class={inputStyle} name="glob" bind:value={rule.glob} required /></label>
            <label class={[fieldLabel, "inline-block"]}>Subcategory <input class={inputStyle} bind:value={rule.subcategory} /></label>
            <div class="mbs-[0.35rem] inline-block text-[0.8rem]">
              {#if !builtIn && rule.category && (draft.rules[index - 1]?.category === rule.category || draft.rules[index + 1]?.category === rule.category)}
                <Button onclick={() => changeRuleCategory(index)}>Change category</Button>
              {/if}
              <Button variant="icon"
                aria-label={`Move rule ${index + 1} up`}
                disabled={index === 0}
                onclick={() => move(index, index - 1)}>↑</Button>
              <Button variant="icon"
                aria-label={`Move rule ${index + 1} down`}
                disabled={index === draft!.rules.length - 1}
                onclick={() => move(index, index + 1)}>↓</Button>
              <Button onclick={() => draft?.rules.splice(index, 1)}>Remove rule</Button>
            </div>
          </li>
        {/each}
      </ol>
      <Button onclick={addRule}>Add rule</Button>
      <Button variant="primary" type="submit" disabled={changed}>Save rules</Button>
      <Button onclick={discard}>Discard edits</Button>
    </fieldset>
  {:else}
    {#if tier.rules.length}
      <div class="overflow-clip rounded-md border border-divider" aria-label="Rules in match order" role="group">
        {#each groups as group}
          <section class="grid grid-cols-[minmax(0,1fr)_minmax(0,3fr)] gap-[0.65rem] px-[0.65rem] py-[0.55rem] not-first:border-bs not-first:border-divider">
            <h3 class="m-0 text-[length:inherit] wrap-anywhere">{group[0].category}</h3>
            <ul class="m-0 grid list-none gap-[0.2rem] p-0">
              {#each group as rule}
                <li class="m-0 flex flex-wrap items-baseline gap-x-[0.55rem] gap-y-[0.15rem]"><code class="wrap-anywhere text-accent">{rule.glob}</code>{#if rule.subcategory}<span class="wrap-anywhere text-muted">{rule.subcategory}</span>{/if}</li>
              {/each}
            </ul>
          </section>
        {/each}
      </div>
    {:else}
      <p class="my-2 text-muted">No category rules.</p>
    {/if}
    {#if tier.custom}
      <Button variant="text" class={tier.rules.length > 0 ? "mbs-[0.45rem]" : undefined}
        disabled={saving || !tier.version}
        onclick={() => tier.version && persist(tier.version, null)}>Reset to {parent} rules</Button>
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
