<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type {
  Categorization, CategoryRule, CategoryRuleDraft, FileCategory, FileSidebarLayout,
} from "./category-settings.js";
import type { DiffLayout, Project, ReviewRetention } from "./revisions.js";
import type { Theme } from "./theme.js";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import arrowLeft from "@iconify-icons/lucide/arrow-left";
import folder from "@iconify-icons/lucide/folder";
import globe from "@iconify-icons/lucide/globe";
import info from "@iconify-icons/lucide/info";
import monitor from "@iconify-icons/lucide/monitor";
import moon from "@iconify-icons/lucide/moon";
import slidersHorizontal from "@iconify-icons/lucide/sliders-horizontal";
import sun from "@iconify-icons/lucide/sun";
import x from "@iconify-icons/lucide/x";
import githubIcon from "@iconify-icons/thesvg/github";
import { invoke } from "@tauri-apps/api/core";
import { type Snippet, onMount, untrack } from "svelte";
import { prefersReducedMotion } from "svelte/motion";
import CategoryRuleForm from "./category-rule-form.svelte";
import GitFetchInterval from "./git-fetch-interval.svelte";
import Button from "./ui/button.svelte";
import DiffLayoutControl from "./ui/diff-layout-control.svelte";
import Picker, { type ChoiceGroup } from "./ui/picker.svelte";

interface Properties {
  projects: Project[];
  drafts: Record<string, CategoryRuleDraft | null>;
  onshortcuts(): void;
  onback(): void;
  onclosed(): void;
  onsaved(): Promise<void>;
  onsavefetchinterval(projectId: number | null, seconds: number | null, version: string): Promise<void>;
  about?: Snippet;
  github?: Snippet;
  initialSection?: "general" | "github";
}

let {
  projects, drafts, onshortcuts, onback, onclosed, onsaved, about, github,
  onsavefetchinterval, initialSection = "general",
}: Properties = $props();
let scope = $state("");
const titles = {
  general   : "General",
  categories: "File categories",
  github    : "GitHub",
  about     : "About",
};
let section = $state<keyof typeof titles>(untrack(() => initialSection));
const checkout = $derived(projects.find(project => project.id.toString() === scope)?.mainCheckout ?? null);
const canConfigureReview = $derived(scope === "" || checkout !== null);

let loadedCheckout = $state<string | null>();
let settings = $state<Categorization>();
let error = $state("");
let retention = $state<ReviewRetention>();
let retentionDays = $state<number>();
let retentionError = $state("");
let retentionWrite = $state<Promise<ReviewRetention> | null>(null);
let fetchIntervalWrite = $state<Promise<void> | null>(null);
const maxRetentionDays = 4_294_967_295;
const validDays = $derived(typeof retentionDays === "number" && Number.isInteger(retentionDays)
  && retentionDays >= 1 && retentionDays <= maxRetentionDays);
let pendingRead = 0;
let saving = $state(false);
let closing = $state(false);
const exitDuration = 150;
let generalButton: HTMLButtonElement | undefined = $state();
let scopePicker: HTMLButtonElement | undefined = $state();
const currentSettings = $derived(canConfigureReview && loadedCheckout === checkout ? settings : null);
const tier = $derived(checkout === null ? currentSettings?.global : currentSettings?.project);
const showGeneral = $derived(section === "general");
const showGitHub = $derived(section === "github");
const globalSection = $derived(showGitHub || section === "about");

let githubButton = $state<HTMLButtonElement>();
onMount(() => {
  const initialButton = initialSection === "github" ? githubButton : generalButton;
  initialButton?.focus({ preventScroll: true });
});

async function load(mainCheckout: string | null): Promise<void> {
  const request = ++pendingRead;
  try {
    if (retentionWrite) await retentionWrite.catch(() => null);
    if (request !== pendingRead) return;

    const response = await invoke<Categorization>("read_category_settings", {
      mainCheckout,
      paths: [],
    });
    if (request !== pendingRead) return;

    const overrideDays = (mainCheckout === null ? response.global : response.project)?.reviewInactivityDays ?? null;
    const reviewRetention = {
      days: overrideDays ?? response.global.reviewInactivityDays ?? 7,
      overrideDays,
    };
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
  if (!closing && !saving && canConfigureReview) void load(checkout);
}

$effect(() => {
  const mainCheckout = checkout;
  error = "";
  retentionError = "";
  if (canConfigureReview) untrack(() => void load(mainCheckout));
  else pendingRead++;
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

function saveRules(version: string, rules: CategoryRule[] | null, groups: FileCategory[] | null): Promise<void> {
  return persist(invoke("save_category_settings", {
    mainCheckout: checkout,
    version,
    rules,
    groups,
  }));
}

async function changeRetention(days: number | null): Promise<void> {
  const version = tier?.version;
  if (saving || retentionWrite || !version) return;

  const mainCheckout = checkout;
  pendingRead++;
  retentionError = "";
  try {
    retentionWrite = invoke<ReviewRetention>("save_review_retention", {
      mainCheckout,
      days,
      version,
    });
    const saved = await retentionWrite;
    if (mainCheckout === checkout) {
      retention = saved;
      retentionDays = saved.days;
      await load(mainCheckout);
    }
  } catch (error_) {
    if (mainCheckout === checkout) retentionError = String(error_);
  } finally {
    retentionWrite = null;
  }
}

function saveRetention(): void {
  if (saving || retentionWrite || !retention) return;

  const days = retentionDays;
  if (!validDays || typeof days !== "number") {
    retentionError = `Enter a whole number from 1 to ${ maxRetentionDays.toLocaleString() }.`;
    return;
  }
  if (days !== retention.days) void changeRetention(days);
}

async function useGlobalRetention(): Promise<void> {
  const mainCheckout = checkout;
  if (retentionWrite) await retentionWrite.catch(() => null);
  if (mainCheckout === checkout && retention?.overrideDays != null) await changeRetention(null);
}

async function saveFetchInterval(projectId: number | null, seconds: number | null): Promise<void> {
  const version = tier?.version;
  if (saving || retentionWrite || !version) return;

  fetchIntervalWrite = persist(onsavefetchinterval(projectId, seconds, version));
  try {
    await fetchIntervalWrite;
  } finally {
    fetchIntervalWrite = null;
  }
}

async function afterSettingsSave(action: () => void): Promise<void> {
  try {
    if (retentionWrite) await retentionWrite;
    if (fetchIntervalWrite) await fetchIntervalWrite;
  } catch {
    return;
  }
  action();
}

function dismiss(): void {
  if (closing) return;
  closing = true;
  onback();
}

// Only the visual cleanup waits for the fade. Reopening cancels the old sheet's timer.
$effect(() => {
  if (!closing) return;
  if (prefersReducedMotion.current) {
    onclosed();
    return;
  }
  const timer = globalThis.setTimeout(onclosed, exitDuration);
  return () => globalThis.clearTimeout(timer);
});

function changeScope(value: string): void {
  void afterSettingsSave(() => {
    if (value !== "" && globalSection) section = "general";
    scope = value;
  });
}

async function changeTheme(theme: Theme): Promise<void> {
  const version = tier?.version;
  if (saving || retentionWrite || !version || theme === currentSettings?.theme) return;

  try {
    await persist(invoke("save_theme", {
      version,
      theme,
    }));
  } catch (error_) {
    error = String(error_);
  }
}

async function changeLayout(layout: DiffLayout): Promise<void> {
  const version = tier?.version;
  if (saving || retentionWrite || !version || layout === currentSettings?.defaultDiffLayout) return;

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

async function changeFileSidebarLayout(layout: FileSidebarLayout): Promise<void> {
  const version = tier?.version;
  if (saving || retentionWrite || !version || layout === (currentSettings?.fileSidebarLayout ?? "hierarchy")) return;

  try {
    await persist(invoke("save_file_sidebar_layout", {
      version,
      layout,
    }));
  } catch (error_) {
    error = String(error_);
  }
}

const navButton = "flex items-center gap-[8px] py-1.5 font-[600]";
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
  if (projects.length === 0) return groups;

  groups.push({
    label : "Projects",
    search: {
      label       : "Find a project",
      emptyMessage: "No matching projects.",
    },
    choices: projects.map((project) => {
      const duplicate = projects.some(other => other.id !== project.id && other.name === project.name);
      const path = project.mainCheckout ?? project.worktrees[0]?.path;
      return {
        value     : String(project.id),
        label     : project.name,
        title     : path ? `${ project.name } (${ path })` : project.name,
        searchText: path ?? "",
        ...duplicate && path && { detail: path },
      };
    }),
  });
  return groups;
});
const setting = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-2 "
  + "border-bs border-divider py-4 compact:grid-cols-1";
const layoutSetting = `${ setting } [&>.ui-segmented]:w-[168px]`;
const description = "m-0 mbs-1 text-muted";
const errorMessage = "m-0 mbs-2 wrap-anywhere text-removed-ink";
const themes = [["system", "System", monitor], ["light", "Light", sun], ["dark", "Dark", moon]] as const;
</script>

{#snippet scopeIcon(project: boolean)}
  <Icon icon={project ? folder : globe} class="ui-icon text-muted" aria-hidden="true" />
{/snippet}

<svelte:window onfocus={refresh} onkeydown={(event) => {
  if (closing || globalThis.document.querySelector("dialog[open]") || saving || event.defaultPrevented || event.key !== "Escape") return;

  if (event.target instanceof HTMLInputElement) event.target.blur();
  void afterSettingsSave(dismiss);
}} />

<div class="backdrop fixed inset-0 z-30 bg-black/20 backdrop-blur-[4px]" inert={closing} style:--exit-duration={`${ exitDuration }ms`}>
  <Button class="absolute inset-0 size-full scale-none rounded-none opacity-0 enabled:cursor-default disabled:opacity-0"
    aria-label="Dismiss settings" tabindex={-1} disabled={saving && !fetchIntervalWrite}
    onclick={() => afterSettingsSave(dismiss)} />
</div>
<main class="fixed inset-0 z-30 m-auto grid h-[min(580px,100dvh-88px)] w-[min(840px,100vw-32px)] grid-cols-[min(188px,25vw)_minmax(0,1fr)]
  grid-rows-[minmax(0,1fr)] overflow-clip rounded-2xl border border-divider bg-canvas shadow-(--ui-shadow)" aria-label="Settings"
  inert={closing} style:--exit-duration={`${ exitDuration }ms`}>
  <aside class="grid min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] bg-[image:var(--ui-projects)]" aria-label="Settings sidebar">
    <div class="grid min-w-0 gap-[15px] px-[12px] pt-[21px] pb-[12px] compact:px-1">
      <strong class="ps-2 text-[17px] tracking-tight">Settings</strong>
      <Picker id="settings-scope" label="Settings scope" value={scope} groups={scopeGroups} minMenuWidth={350} align="start"
        bind:trigger={scopePicker} disabled={saving} onselect={changeScope}>
        {#snippet icon()}
          {@render scopeIcon(scope !== "")}
        {/snippet}
        {#snippet optionIcon(choice)}
          {@render scopeIcon(choice.value !== "")}
        {/snippet}
      </Picker>
    </div>
    <nav class="flex min-h-0 flex-col gap-1 overflow-auto overscroll-none px-[12px] compact:px-1" aria-label="Settings sections">
      <Button variant="row" class={navButton} bind:element={generalButton} aria-current={showGeneral ? "page" : undefined}
        disabled={saving} onclick={() => section = "general"}>
        <Icon icon={slidersHorizontal} class="ui-icon" aria-hidden="true" />
        General
      </Button>
      <Button variant="row" class={navButton} aria-current={section === "categories" ? "page" : undefined}
        disabled={saving} onclick={() => afterSettingsSave(() => section = "categories")}>
        <Icon icon={folder} class="ui-icon" aria-hidden="true" />
        File categories
      </Button>
      {#if scope === "" && github}
        <Button variant="row" class={navButton} bind:element={githubButton} aria-current={showGitHub ? "page" : undefined}
          disabled={saving} onclick={() => afterSettingsSave(() => section = "github")}>
          <Icon icon={githubIcon} class="ui-icon" aria-hidden="true" />
          GitHub
        </Button>
      {/if}
      {#if scope === "" && about}
        <Button variant="row" class={[navButton, "mt-auto"]} aria-current={section === "about" ? "page" : undefined}
          disabled={saving} onclick={() => afterSettingsSave(() => section = "about")}>
          <Icon icon={info} class="ui-icon" aria-hidden="true" />
          About
        </Button>
      {/if}
    </nav>
    <footer class="min-w-0 p-[12px] compact:px-1">
      <Button class="group flex w-full items-center justify-center gap-[8px] border-transparent font-semibold shadow-(--ui-raised)
        enabled:active:bg-foreground/11 compact:gap-[6px] compact:text-[12px]" disabled={saving} onclick={() => afterSettingsSave(dismiss)}>
        <Icon icon={arrowLeft} class="ui-icon motion-safe:transition-transform ease-sidebar motion-safe:group-hover:-translate-x-[1.5px]"
          aria-hidden="true" />
        Return to review
      </Button>
    </footer>
  </aside>

  <div class="grid min-w-0 grid-rows-[auto_minmax(0,1fr)]">
    <header class="flex min-h-[72px] items-center gap-3 px-7">
      <h1 id="settings-section-title" class="m-0 me-auto text-[17px] tracking-tight">
        {titles[section]}
      </h1>
      <Button variant="quiet" aria-label="Close settings" title="Close settings" disabled={saving} onclick={() => afterSettingsSave(dismiss)}>
        <Icon icon={x} class="ui-icon" aria-hidden="true" />
      </Button>
    </header>
    <div class="min-w-0 overflow-auto overscroll-none [scrollbar-gutter:stable]">
      <section class="box-border px-7 pb-6 compact:px-[0.7rem]" aria-labelledby="settings-section-title">
        {#if showGeneral}
          {#if scope === "" && currentSettings}
            <div class={setting}>
              <div>
                <h2 class="m-0 text-[1rem]">Theme</h2>
                <p class={description}>System follows your device appearance.</p>
              </div>
              <div class="ui-segmented grid-cols-3 justify-self-start" role="group" aria-label="Theme">
                {#each themes as [option, label, icon] (option)}
                  <Button variant="segment" aria-pressed={currentSettings.theme === option}
                    disabled={saving || retentionWrite !== null || !tier?.version} onclick={() => changeTheme(option)}>
                    <Icon {icon} class="size-[14px]" aria-hidden="true" />{label}
                  </Button>
                {/each}
              </div>
            </div>
          {/if}
          {#if checkout === null && currentSettings}
            <div class={layoutSetting}>
              <div>
                <h2 class="m-0 text-[1rem]">Default diff layout</h2>
                <p class={description}>New reviews use this layout.</p>
              </div>
              <DiffLayoutControl value={currentSettings.defaultDiffLayout ?? "unified"} label="Default diff layout"
                disabled={saving || !tier?.version} onselect={changeLayout} />
            </div>
            <div class={layoutSetting}>
              <h2 class="m-0 text-[1rem]">Files sidebar layout</h2>
              <div class="ui-segmented" role="group" aria-label="Files sidebar layout">
                <Button variant="segment" aria-pressed={(currentSettings.fileSidebarLayout ?? "hierarchy") === "hierarchy"}
                  disabled={saving || !tier?.version} onclick={() => changeFileSidebarLayout("hierarchy")}>Hierarchy</Button>
                <Button variant="segment" aria-pressed={currentSettings.fileSidebarLayout === "flat"}
                  disabled={saving || !tier?.version} onclick={() => changeFileSidebarLayout("flat")}>Flat list</Button>
              </div>
            </div>
          {/if}
          {#if currentSettings && retention}
            <form class={setting} novalidate onsubmit={(event) => {
              event.preventDefault();
              saveRetention();
            }}>
              <div>
                <h2 class="m-0 text-[1rem]"><label for="review-retention-days">Review inactivity limit</label></h2>
                <p class={description}>Remove unfinished commit reviews after this many days away.</p>
                {#if checkout !== null && retention.overrideDays === null}
                  <p class={description}>Using the global setting.</p>
                {/if}
                {#if retentionError}<p id="retention-error" class={description} role="alert">{retentionError}</p>{/if}
              </div>
              <div class="settings-interval">
                <input id="review-retention-days" class="ui-input inline-20" type="number" min="1" max={maxRetentionDays} step="1"
                  bind:value={retentionDays} aria-label="Review inactivity limit in days" required disabled={saving}
                  readonly={retentionWrite !== null || !tier?.version} aria-invalid={!!retentionError && !validDays}
                  aria-describedby={retentionError ? "retention-error" : undefined}
                  oninput={() => retentionError = ""}
                  onblur={saveRetention} />
                <span class="text-muted">days</span>
                {#if checkout !== null && retention.overrideDays !== null}
                  <Button class="col-span-full justify-self-start" disabled={saving || retentionWrite !== null || !tier?.version}
                    onclick={useGlobalRetention}>Use global setting</Button>
                {/if}
              </div>
            </form>
          {/if}
          {#if currentSettings}
            {#key scope}
              <GitFetchInterval globalSeconds={currentSettings.global.gitFetchIntervalSeconds ?? 60}
                override={currentSettings.project?.gitFetchIntervalSeconds ?? null} projectId={scope === "" ? null : Number(scope)}
                saving={saving || retentionWrite !== null} disabled={!tier?.version} onsave={saveFetchInterval} />
            {/key}
          {/if}
          {#if scope === ""}
            <div class={setting}>
              <h2 class="m-0 text-[1rem]">Keyboard shortcuts</h2>
              <Button onclick={onshortcuts}>Show shortcuts</Button>
            </div>
          {/if}
        {:else if showGitHub}
          {@render github?.()}
        {:else if section === "about"}
          {@render about?.()}
        {:else}
          <p class={description}>Assign changed files to categories using glob patterns.</p>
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
        {#if !globalSection}
          {#if error}
            <p class={errorMessage} role="alert">{error}</p>
          {:else if !canConfigureReview}
            <p class={description}>Add the main checkout to configure this project's settings.</p>
          {:else if !currentSettings}
            <p class={description} role="status">Loading settings…</p>
          {/if}
          {#if tier?.error}
            <p class={errorMessage} role="alert">{tier.error}</p>
          {/if}
          {#if checkout !== null && currentSettings?.global.error}
            <p class={errorMessage} role="alert">{currentSettings.global.error}</p>
          {/if}
        {/if}
      </section>
    </div>
  </div>
</main>

<style>
  @media (prefers-reduced-motion: no-preference) {
    .backdrop { animation: fade 180ms ease-out; }
    .backdrop[inert] { animation: none; opacity: 0; transition: opacity var(--exit-duration) ease-in; }
    main { animation: enter 200ms var(--ease-sidebar); }
    main[inert] { animation: leave var(--exit-duration) ease-in both; }
    @keyframes fade { from { opacity: 0; } }
    @keyframes enter { from { opacity: 0; translate: 0 6px; } }
    @keyframes leave { to { opacity: 0; translate: 0 5px; } }
  }
</style>
