<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { Categorization, CategoryRule, CategoryRuleDraft } from "./category-settings.js";
import type { DiffLayout, Project, ReviewRetention } from "./revisions.js";
import { invoke } from "@tauri-apps/api/core";
import { onMount } from "svelte";
import CategoryRuleForm from "./category-rule-form.svelte";
import Button from "./ui/button.svelte";
import DiffLayoutControl from "./ui/diff-layout-control.svelte";
import Picker, { type ChoiceGroup } from "./ui/picker.svelte";
import WorkspaceBrand from "./workspace-brand.svelte";

interface Properties {
  projects: Project[];
  drafts: Record<string, CategoryRuleDraft | null>;
  sidebarWidth: number;
  onback(): void;
  onsaved(): Promise<void>;
}

let { projects, drafts, sidebarWidth, onback, onsaved }: Properties = $props();
const configurableProjects = $derived(projects.filter(project => project.mainCheckout !== null));
let scope = $state("");
let section = $state<"general" | "categories">("general");
const checkout = $derived(configurableProjects.find(project => project.id.toString() === scope)?.mainCheckout ?? null);

let loadedCheckout = $state<string | null>();
let settings = $state<Categorization>();
let error = $state("");
let retention = $state<ReviewRetention>();
let retentionDays = $state<number>();
let retentionError = $state("");
const maxRetentionDays = 4_294_967_295;
const validDays = $derived(typeof retentionDays === "number" && Number.isInteger(retentionDays)
  && retentionDays >= 1 && retentionDays <= maxRetentionDays);
let pendingRead = 0;
let saving = $state(false);
let backButton: HTMLButtonElement | undefined = $state();
let scopePicker: HTMLButtonElement | undefined = $state();
const currentSettings = $derived(loadedCheckout === checkout ? settings : null);
const tier = $derived(checkout === null ? currentSettings?.global : currentSettings?.project);
const showGeneral = $derived(section === "general");

onMount(() => backButton?.focus({ preventScroll: true }));

async function load(mainCheckout: string | null): Promise<void> {
  const request = ++pendingRead;
  try {
    const [response, reviewRetention] = await Promise.all([
      invoke<Categorization>("read_category_settings", {
        mainCheckout,
        paths: [],
      }),
      invoke<ReviewRetention>("read_review_retention", { mainCheckout }),
    ]);
    if (request !== pendingRead) return;

    const pristine = retentionDays === retention?.days;
    if (loadedCheckout !== mainCheckout || pristine) retentionDays = reviewRetention.days;
    loadedCheckout = mainCheckout;
    settings = response;
    retention = reviewRetention;
    error = "";
  } catch (error_) {
    if (request === pendingRead) error = String(error_);
  }
}

function refresh(): void {
  if (!saving) void load(checkout);
}

$effect(() => {
  const mainCheckout = checkout;
  error = "";
  retentionError = "";
  void load(mainCheckout);
});

async function persist(action: Promise<unknown>): Promise<void> {
  saving = true;
  try {
    await action;
    await Promise.all([load(checkout), onsaved()]);
  } finally {
    saving = false;
  }
}

function saveRules(version: string, rules: CategoryRule[] | null): Promise<void> {
  return persist(invoke("save_category_settings", {
    mainCheckout: checkout,
    version,
    rules,
  }));
}

async function changeRetention(days: number | null): Promise<void> {
  if (saving) return;

  saving = true;
  pendingRead++;
  retentionError = "";
  try {
    retention = await invoke<ReviewRetention>("save_review_retention", {
      mainCheckout: checkout,
      days,
    });
    retentionDays = retention.days;
  } catch (error_) {
    retentionError = String(error_);
  } finally {
    saving = false;
  }
}

async function changeLayout(layout: DiffLayout): Promise<void> {
  const version = tier?.version;
  if (saving || !version || layout === currentSettings?.defaultDiffLayout) return;

  try {
    const parameters = {
      version,
      layout,
    };
    await persist(invoke("save_default_diff_layout", parameters));
  } catch (error_) {
    error = String(error_);
  }
}

const navButton = "flex items-center gap-1.5 py-1.5 font-[600]";
const scopeGroups = $derived.by(() => {
  const groups: ChoiceGroup[] = [
    {
      choices: [
        {
          value: "",
          label: "Global",
        },
      ],
    },
  ];
  if (configurableProjects.length === 0) return groups;

  groups.push({
    label : "Projects",
    search: {
      label       : "Find a project",
      emptyMessage: "No matching projects.",
    },
    choices: configurableProjects.map((project) => {
      const duplicate = configurableProjects.some(other => other.id !== project.id && other.name === project.name);
      return {
        value     : String(project.id),
        label     : project.name,
        title     : `${ project.name } (${ project.mainCheckout })`,
        searchText: project.mainCheckout ?? "",
        ...duplicate && project.mainCheckout && { detail: project.mainCheckout },
      };
    }),
  });
  return groups;
});
const setting = `mbs-[1.3rem] flex flex-wrap items-center justify-between gap-[0.65rem]
  border-bs border-be border-divider py-3`;
const description = "m-0 mbs-1 text-muted";
const errorMessage = "m-0 mbs-2 wrap-anywhere text-removed-ink";
</script>

{#snippet scopeIcon(project: boolean)}
  {#if project}
    <svg class="ui-icon text-muted" aria-hidden="true" viewBox="0 0 16 16"><path d="M1.8 4.6a1.2 1.2 0 0 1 1.2-1.2h3l1.4 1.5H13a1.2 1.2 0 0 1 1.2 1.2v5.6a1.2 1.2 0 0 1-1.2 1.2H3a1.2 1.2 0 0 1-1.2-1.2Z" /></svg>
  {:else}
    <svg class="ui-icon text-muted" aria-hidden="true" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.8" /><ellipse cx="8" cy="8" rx="2.5" ry="5.8" /><path d="M2.2 8h11.6" /></svg>
  {/if}
{/snippet}

<svelte:window onfocus={refresh} onkeydown={(event) => {
  if (saving || event.defaultPrevented || event.key !== "Escape") return;

  if (event.target instanceof HTMLInputElement) event.target.blur();
  onback();
}} />

<main class="fixed inset-0 z-5 grid grid-cols-[min(var(--projects-width),40vw)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] bg-canvas"
  style:--projects-width={`${ sidebarWidth }px`} aria-label="Settings">
  <aside class="grid min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] border-e border-divider bg-surface" aria-label="Settings sidebar">
    <header class="workspace-sidebar-header">
      <Button variant="row" class={navButton} bind:element={backButton} aria-label="Back to review" disabled={saving} onclick={onback}>
        <svg class="ui-icon" aria-hidden="true" viewBox="0 0 16 16"><path d="M13.5 8h-11m4-4-4 4 4 4" /></svg>
        Back to review
      </Button>
    </header>
    <nav class="grid content-start gap-[0.2rem] overflow-auto px-[0.65rem] py-[0.35rem] compact:px-1" aria-label="Settings sections">
      <Button variant="row" class={navButton} aria-current={showGeneral ? "page" : undefined}
        disabled={saving} onclick={() => section = "general"}>
        <svg class="ui-icon" aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 4h11m-11 4h11m-11 4h11M6 2.6v2.8m4 1.2v2.8M6 10.6v2.8" /></svg>
        General
      </Button>
      <Button variant="row" class={navButton} aria-current={!showGeneral ? "page" : undefined}
        disabled={saving} onclick={() => section = "categories"}>
        <svg class="ui-icon" aria-hidden="true" viewBox="0 0 16 16"><path d="M1.8 4.6a1.2 1.2 0 0 1 1.2-1.2h3l1.4 1.5H13a1.2 1.2 0 0 1 1.2 1.2v5.6a1.2 1.2 0 0 1-1.2 1.2H3a1.2 1.2 0 0 1-1.2-1.2Z" /></svg>
        File categories
      </Button>
    </nav>
    <footer class="workspace-sidebar-footer">
      <WorkspaceBrand />
    </footer>
  </aside>

  <div class="grid min-w-0 grid-rows-[auto_minmax(0,1fr)]">
    <header class="box-border flex min-h-(--ui-toolbar-height) items-center justify-between gap-[0.45rem] border-be border-divider bg-toolbar px-[0.9rem] py-[0.35rem]">
      <strong class="text-[0.95rem]">Settings</strong>
      <Picker id="settings-scope" label="Settings scope" value={scope} groups={scopeGroups} minMenuWidth={350}
        class="max-w-[min(16rem,65%)] min-w-[min(10rem,65%)]" bind:trigger={scopePicker} disabled={saving}
        onselect={value => {
          if (value === scope) return;

          scope = value;
          section = "categories";
        }}>
        {#snippet icon()}
          {@render scopeIcon(checkout !== null)}
        {/snippet}
        {#snippet optionIcon(choice)}
          {@render scopeIcon(choice.value !== "")}
        {/snippet}
      </Picker>
    </header>
    <div class="min-w-0 overflow-auto [scrollbar-gutter:stable]">
      <section class="mx-auto box-border max-w-[54rem] px-6 py-[1.7rem] compact:px-[0.7rem]" aria-labelledby="settings-section-title">
        {#if showGeneral}
          <h1 id="settings-section-title" class="m-0 text-[1.45rem] tracking-tight">General</h1>
          {#if checkout === null && currentSettings}
            <div class={setting}>
              <div>
                <h2 class="m-0 text-[0.95rem]">Default diff layout</h2>
                <p class={description}>New reviews use this layout.</p>
              </div>
              <DiffLayoutControl value={currentSettings.defaultDiffLayout ?? "unified"} label="Default diff layout"
                disabled={saving || !tier?.version} onselect={changeLayout} />
            </div>
          {/if}
          {#if currentSettings && retention}
            <form class={setting} onsubmit={(event) => {
              event.preventDefault();
              if (validDays) void changeRetention(retentionDays ?? null);
            }}>
              <div>
                <h2 class="m-0 text-[0.95rem]"><label for="review-retention-days">Review inactivity limit</label></h2>
                <p class={description}>Remove unfinished commit reviews after this many days away.</p>
                {#if checkout !== null && retention.overrideDays === null}
                  <p class={description}>Using the global setting.</p>
                {/if}
                {#if retentionError}<p class={description} role="alert">{retentionError}</p>{/if}
              </div>
              <div class="flex flex-wrap items-center gap-[0.35rem]">
                <input id="review-retention-days" class="ui-input inline-20" type="number" min="1" max={maxRetentionDays} step="1"
                  bind:value={retentionDays} required disabled={saving} />
                <Button variant="primary" type="submit" disabled={saving || !validDays
                  || (retentionDays === retention.days && (checkout === null || retention.overrideDays !== null))}>Save</Button>
                {#if checkout !== null && retention.overrideDays !== null}
                  <Button disabled={saving} onclick={() => changeRetention(null)}>Use global setting</Button>
                {/if}
              </div>
            </form>
          {/if}
        {:else}
          <h1 id="settings-section-title" class="m-0 text-[1.45rem] tracking-tight">File categories</h1>
          <p class={description}>The first matching glob wins. Unmatched files go to Source.</p>
          {#if tier}
            {#key checkout}
              {@const draftKey = scope}
              <CategoryRuleForm scope={checkout === null ? "Global" : "Project"}
                parent={checkout === null ? "built-in" : "Global"} {tier} {refresh} save={saveRules}
                initialDraft={drafts[draftKey] ?? null} ondraft={(draft) => drafts[draftKey] = draft}
                onglobal={() => {
                  scope = "";
                  scopePicker?.focus();
                }} />
            {/key}
          {/if}
        {/if}
        {#if error}
          <p class={errorMessage} role="alert">{error}</p>
        {:else if !currentSettings}
          <p class={description} role="status">Loading settings…</p>
        {/if}
        {#if tier?.error}
          <p class={errorMessage} role="alert">{tier.error}</p>
        {/if}
        {#if checkout !== null && currentSettings?.global.error}
          <p class={errorMessage} role="alert">{currentSettings.global.error}</p>
        {/if}
      </section>
    </div>
  </div>
</main>
