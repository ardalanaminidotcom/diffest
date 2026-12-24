<script lang="ts">
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import search from "@iconify-icons/lucide/search";
import GitHubIndicator from "./github-indicator.svelte";
import { type Project, canOpenProject } from "./revisions.js";
import Button from "./ui/button.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  projects: Project[];
  activeProjectId: number | null;
  disabled: boolean;
  checkoutLabel(path: string): string;
  onopen(project: Project): Promise<boolean>;
}
/* eslint-enable @stylistic/key-spacing */

const { projects, activeProjectId, disabled, checkoutLabel, onopen }: Properties = $props();
let root: HTMLDivElement;
let field: HTMLInputElement;
let fieldWidth = $state(0);
let query = $state("");
let open = $state(false);
const term = $derived(query.trim().toLocaleLowerCase());
const expanded = $derived(open && term !== "" && !disabled);
const matches = $derived.by(() => {
  if (!expanded) return [];

  return projects.flatMap((project) => {
    const checkout = project.mainCheckout ?? project.lastKnownCheckout;
    const repository = project.githubRepository?.fullName;
    const paths = [checkout, ...project.worktrees.map(worktree => worktree.path), repository];
    const path = paths.find((place) => {
      if (!place) return false;

      return place.toLocaleLowerCase().includes(term) || checkoutLabel(place).toLocaleLowerCase()
        .includes(term);
    });
    if (!path && !project.name.toLocaleLowerCase().includes(term)) return [];

    const match = {
      project,
      path: path ?? checkout ?? repository,
    };
    return [match];
  });
});

function dismiss(event: PointerEvent | FocusEvent): void {
  const destination = event.type === "focusout" ? (event as FocusEvent).relatedTarget : event.target;

  // Some webviews blur the search field without reporting the button being pressed.
  if (destination instanceof globalThis.Node && !root.contains(destination)) open = false;
}

async function choose(project: Project): Promise<void> {
  query = "";
  open = false;
  if (!await onopen(project)) field.focus();
}

function navigate(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === "Escape" && query) {
    event.preventDefault();
    event.stopPropagation();
    query = "";
    field.focus();
    open = false;
    return;
  }
  if (!expanded) return;
  const buttons = [...root.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  if (event.key === "Enter" && event.target === field) {
    event.preventDefault();
    buttons[0]?.click();
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;

  event.preventDefault();
  const focusOrder = [field, ...buttons];
  const index = focusOrder.indexOf(event.target as HTMLInputElement | HTMLButtonElement);
  const step = event.key === "ArrowDown" ? 1 : -1;
  focusOrder[(index + step + focusOrder.length) % focusOrder.length]?.focus();
}

$effect(() => {
  if (disabled) open = false;
});
</script>

<svelte:window onpointerdown={dismiss} />

<div class="relative min-w-0 flex-1" role="search" bind:this={root} onfocusout={dismiss}>
  <Icon icon={search} class="ui-icon pointer-events-none absolute start-2 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
  <input class="ui-input w-full ps-[29px] font-normal placeholder:text-muted" type="search" aria-label="Search projects"
    placeholder={fieldWidth < 144 ? "Search" : "Search projects"} bind:clientWidth={fieldWidth}
    aria-controls={expanded ? "project-search-results" : undefined} autocomplete="off"
    {disabled} bind:this={field} bind:value={query} onfocus={() => { open = true; }}
    oninput={() => { open = true; }} onkeydown={navigate} />
  {#if expanded}
    <section id="project-search-results" aria-label="Project search results"
      class="absolute -start-[4px] top-full z-10 mt-[7px] box-border max-h-[min(330px,50dvh)] w-[calc(100cqi-18px)] overflow-auto
        overscroll-contain rounded-[10px] border border-divider bg-field p-[4px] font-normal @max-[191px]/sidebar:start-0">
      {#each matches as { project, path } (project.id)}
        <Button variant="row" class="grid min-h-[46px] w-full grid-cols-[minmax(0,1fr)_auto] content-center px-[6px] py-[3px]
          leading-[19px] focus-visible:-outline-offset-2 [&_.github-indicator]:col-start-2 [&_.github-indicator]:row-start-2
          [&_.github-indicator]:w-[24px] [&_svg]:size-[14px]"
          aria-current={project.id === activeProjectId ? "true" : undefined} title={path ?? project.name}
          disabled={!canOpenProject(project)} onkeydown={navigate} onclick={() => void choose(project)}>
          <strong class="truncate">{project.name}</strong>
          {#if path}<small class="col-start-1 truncate text-[11px] text-muted">{checkoutLabel(path)}</small>{/if}
          <GitHubIndicator repository={project.githubRepository?.fullName} />
        </Button>
      {:else}
        <p class="m-0 px-1.5 py-1 text-muted" role="status">No matching projects</p>
      {/each}
    </section>
  {/if}
</div>
