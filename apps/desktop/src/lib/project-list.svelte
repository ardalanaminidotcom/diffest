<script lang="ts">
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import arrowDown from "@iconify-icons/lucide/arrow-down";
import arrowUp from "@iconify-icons/lucide/arrow-up";
import ellipsis from "@iconify-icons/lucide/ellipsis";
import gripVertical from "@iconify-icons/lucide/grip-vertical";
import palette from "@iconify-icons/lucide/palette";
import pencil from "@iconify-icons/lucide/pencil";
import pin from "@iconify-icons/lucide/pin";
import pinOff from "@iconify-icons/lucide/pin-off";
import trash from "@iconify-icons/lucide/trash-2";
import x from "@iconify-icons/lucide/x";
import { invoke } from "@tauri-apps/api/core";
import { tick } from "svelte";
import GitHubIndicator from "./github-indicator.svelte";
import ProjectIcon from "./project-icon.svelte";
import { type Project, canOpenProject } from "./revisions.js";
import Button from "./ui/button.svelte";
import Picker, { type ChoiceGroup } from "./ui/picker.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  projects: Project[];
  pinnedProjectIds: number[];
  activeProjectId: number | null;
  busy: boolean;
  checkoutLabel(path: string): string;
  onopen(project: Project): void;
  onclose(project: Project): void;
  onremove(project: Project): void;
  onpins(ids: number[], announcement: string): Promise<void>;
  onrename(project: Project, name: string): Promise<void>;
}

interface DropTarget {
  id: number;
  after: boolean;
}
/* eslint-enable @stylistic/key-spacing */

const {
  projects, pinnedProjectIds, activeProjectId, busy, checkoutLabel, onopen, onclose, onpins, onremove, onrename,
}: Properties = $props();

const pinned = $derived(pinnedProjectIds.flatMap((id) => {
  const project = projects.find(item => item.id === id);
  return project ? [project] : [];
}));
const other = $derived(projects.filter(project => !pinnedProjectIds.includes(project.id)));
let listElement = $state<HTMLDivElement>();
let dragged = $state<Project | null>(null);
let dropTarget = $state<DropTarget | null>(null);
let linkError = $state<number | null>(null);
let iconId = $state<number | null>(null);
let renamedId = $state<number | null>(null);
let displayName = $state("");
let renameError = $state("");
let nameField: HTMLInputElement | undefined = $state();

const actionIcons = {
  pin,
  unpin : pinOff,
  up    : arrowUp,
  down  : arrowDown,
  rename: pencil,
  icon  : palette,
  close : x,
  remove: trash,
};

function actions(index: number, selected: boolean): ChoiceGroup[] {
  const isPinned = index >= 0;
  const pinChoice = {
    value: isPinned ? "unpin" : "pin",
    label: isPinned ? "Unpin project" : "Pin project",
  };
  const moveChoices = isPinned
    ? [
        {
          value   : "up",
          label   : "Move up",
          disabled: index === 0,
        },
        {
          value   : "down",
          label   : "Move down",
          disabled: index === pinned.length - 1,
        },
      ]
    : [];
  return [
    {
      choices: [
        {
          value: "rename",
          label: "Rename project",
        },
        {
          value: "icon",
          label: "Change project icon…",
        },
        pinChoice,
        ...moveChoices,
        ...selected
          ? [
              {
                value: "close",
                label: "Close project",
              },
            ]
          : [],
        {
          value: "remove",
          label: "Remove from Diffest",
        },
      ],
    },
  ];
}

function actionId(id: number): string {
  return `project-actions-${ id }`;
}

function gripId(id: number): string {
  return `project-reorder-${ id }`;
}

function focusActions(id: number): void {
  listElement?.querySelector<HTMLButtonElement>(`#${ actionId(id) }`)?.focus();
}

function focusProject(id: number): boolean {
  const row = listElement?.querySelector<HTMLButtonElement>(`#project-open-${ id }`);
  row?.focus();
  return Boolean(row);
}

async function savePins(ids: number[], id: number, announcement: string): Promise<void> {
  const grip = listElement?.querySelector<HTMLButtonElement>(`#${ gripId(id) }`);
  const gripFocused = grip && grip === globalThis.document.activeElement;
  await onpins(ids, announcement);
  await tick();
  if (gripFocused) grip.focus();
  else focusActions(id);
}

function move(project: Project, target: number, after: boolean): void {
  const ids = pinnedProjectIds.filter(id => id !== project.id);
  const targetIndex = ids.indexOf(target);
  if (targetIndex === -1) return;
  const index = targetIndex + Number(after);
  if (index === pinnedProjectIds.indexOf(project.id)) return;
  ids.splice(index, 0, project.id);
  void savePins(ids, project.id, `${ project.name } moved to position ${ index + 1 } of ${ ids.length }.`);
}

function moveByOne(project: Project, index: number, after: boolean): void {
  const neighbor = pinned[index + (after ? 1 : -1)];
  if (neighbor) move(project, neighbor.id, after);
}

async function startRename(project: Project): Promise<void> {
  renamedId = project.id;
  displayName = project.name;
  renameError = "";
  await tick();
  nameField?.focus();
  nameField?.select();
}

async function finishRename(project: Project): Promise<void> {
  renamedId = null;
  await tick();
  focusActions(project.id);
}

async function saveName(project: Project): Promise<void> {
  const name = displayName.trim();
  if (busy || !name || name === project.name) return;

  renameError = "";
  try {
    await onrename(project, name);
  } catch (error) {
    renameError = String(error);
    await tick();
    nameField?.focus();
    return;
  }
  await finishRename(project);
}

function select(project: Project, index: number, value: string): void {
  if (value === "icon") iconId = project.id;
  if (value === "rename") void startRename(project);
  if (value === "close") onclose(project);
  if (value === "remove") onremove(project);
  if (value === "pin") void savePins([...pinnedProjectIds, project.id], project.id, `${ project.name } pinned.`);
  if (value === "unpin") {
    const ids = pinnedProjectIds.filter(id => id !== project.id);
    void savePins(ids, project.id, `${ project.name } unpinned.`);
  }
  if (value === "up" || value === "down") moveByOne(project, index, value === "down");
}

async function openRepository(project: Project): Promise<void> {
  const repository = project.githubRepository?.fullName;
  if (!repository) return;
  linkError = null;
  try {
    await invoke("open_external_url", { url: `https://github.com/${ repository }` });
  } catch {
    linkError = project.id;
  }
}

function dragStart(event: DragEvent, project: Project): void {
  if (busy || !event.dataTransfer) return;
  dragged = project;
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("application/x-diffest-project", String(project.id));
  const handle = event.currentTarget as HTMLElement;
  const row = handle.closest("li");
  if (row) event.dataTransfer.setDragImage(row, handle.offsetWidth / 2, row.offsetHeight / 2);
}

function dragOver(event: DragEvent, id: number, isPinned: boolean): void {
  if (!isPinned || !dragged || dragged.id === id || busy) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const midpoint = bounds.height / 2;
  dropTarget = {
    id,
    after: event.clientY - bounds.top > midpoint,
  };
}

function endDrag(): void {
  dragged = null;
  dropTarget = null;
}

function drop(event: DragEvent, id: number): void {
  if (!dragged || dropTarget?.id !== id || busy) return;
  event.preventDefault();
  move(dragged, id, dropTarget.after);
  endDrag();
}

export { focusActions, focusProject };
</script>

{#snippet rows(items: Project[], isPinned: boolean)}
  {#each items as project, index (project.id)}
    {@const selected = activeProjectId === project.id}
    {@const checkout = project.mainCheckout ?? project.lastKnownCheckout}
    {@const repository = project.githubRepository?.fullName}
    {@const detail = checkout ? checkoutLabel(checkout) : repository}
    <li class="not-first:mt-0.5"
      ondragover={event => dragOver(event, project.id, isPinned)}
      ondragleave={event => {
        if (dropTarget?.id !== project.id) return;
        const related = event.relatedTarget;
        if (!(related instanceof globalThis.Node) || !event.currentTarget.contains(related)) dropTarget = null;
      }}
      ondrop={event => drop(event, project.id)}>
      <div class={[
        "project-row relative grid min-w-0 rounded-[9px]",
        renamedId === project.id && "editing",
        selected && "selected",
        dragged?.id === project.id && "opacity-50",
        dropTarget?.id === project.id && "before:pointer-events-none before:absolute before:inset-x-0 before:z-1 before:h-0.5 before:rounded before:bg-accent",
        dropTarget?.id === project.id && (dropTarget.after ? "before:-bottom-0.5" : "before:-top-0.5"),
      ]}>
        {#if renamedId === project.id}
          <form class="grid w-full min-w-0 gap-1 px-1.5 py-1.5"
            onsubmit={event => { event.preventDefault(); void saveName(project); }}>
            <label class="font-semibold" for="project-display-name">Display name</label>
            <input id="project-display-name" class="ui-input w-full" bind:this={nameField} bind:value={displayName}
              required readonly={busy} aria-describedby="project-rename-description"
              onkeydown={event => {
                if (event.key !== "Escape" || busy || event.isComposing) return;
                event.preventDefault();
                void finishRename(project);
              }} />
            <p id="project-rename-description" class="m-0 text-[0.85rem] text-muted">Shown only in Diffest.</p>
            {#if checkout}
              <p class="m-0 text-[0.85rem] text-muted">Folder path
                <code class="block wrap-anywhere">{checkout}</code>
              </p>
            {/if}
            {#if renameError}<p class="m-0 wrap-anywhere text-removed-ink" role="alert">{renameError}</p>{/if}
            <div class="flex flex-wrap justify-end gap-1">
              <Button type="button" variant="text" disabled={busy} onclick={() => void finishRename(project)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={busy || !displayName.trim() || displayName.trim() === project.name}>
                Save name
              </Button>
            </div>
          </form>
        {:else}
          {#if isPinned}
            <Button id={gripId(project.id)} variant="quiet" class="project-grip shrink-0 px-0 enabled:cursor-grab active:cursor-grabbing"
              aria-label={`Reorder ${ project.name }`} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
              title="Drag to reorder. Press Alt + Up or Down to move using the keyboard."
              disabled={busy} draggable={!busy} ondragstart={event => dragStart(event, project)} ondragend={endDrag}
              onkeydown={event => {
                if (!event.altKey || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
                event.preventDefault();
                moveByOne(project, index, event.key === "ArrowDown");
              }}>
              <Icon icon={gripVertical} class="ui-icon" aria-hidden="true" />
            </Button>
          {/if}
          <ProjectIcon {project} {busy} editing={iconId === project.id} onedit={open => { iconId = open ? project.id : null; }} />
          <Button id={`project-open-${ project.id }`} variant="row" class="project-open min-w-0 border-transparent [&[aria-current]]:bg-transparent"
            title={checkout ?? repository ?? project.name} aria-current={selected ? "true" : undefined}
            onclick={() => onopen(project)} disabled={busy || !canOpenProject(project)}>
            <span class={["min-w-0 leading-[22px]", detail && "pt-[3px]"]}>
              <strong class="block truncate">{project.name}</strong>
              {#if detail}<small class="block truncate text-[11px] text-muted">{detail}</small>{/if}
            </span>
          </Button>
          <Picker id={actionId(project.id)} label={`Actions for ${ project.name }`} value="" groups={actions(isPinned ? index : -1, selected)}
            iconOnly="quiet" actionMenu minMenuWidth={196} disabled={busy}
            class="project-actions [&_button[value=remove]]:text-removed-ink"
            onselect={value => select(project, isPinned ? index : -1, value)}>
            {#snippet icon()}
              <Icon icon={ellipsis} class="ui-icon" aria-hidden="true" />
            {/snippet}
            {#snippet optionIcon(choice)}
              <Icon icon={actionIcons[choice.value as keyof typeof actionIcons]} class="ui-icon" aria-hidden="true" />
            {/snippet}
          </Picker>
          {#if repository}
            <Button variant="quiet" class="repository-link" aria-label={`Open ${ repository } on GitHub`}
              title={`Open ${ repository } on GitHub`} onclick={() => void openRepository(project)}>
              <GitHubIndicator {repository} />
            </Button>
          {/if}
        {/if}
      </div>
      {#if linkError === project.id}
        <p role="alert" class="m-0 px-2 text-[12px] text-removed-ink">Couldn’t open GitHub in your browser.</p>
      {/if}
      {#if project.worktreeError}
        <p class="m-0 px-[0.52rem] text-[0.85rem] wrap-anywhere text-muted">{project.worktreeError}</p>
      {/if}
    </li>
  {/each}
{/snippet}

<div class="project-list overflow-auto overscroll-none px-[9px] pt-3 pb-5" bind:this={listElement}>
  {#if pinned.length}
    <h2 class="m-0 px-[10px] pb-1.5 text-[11.5px] font-semibold text-muted">
      Pinned
    </h2>
    <ul class="m-0 list-none p-0" aria-label="Pinned projects">
      {@render rows(pinned, true)}
    </ul>
  {/if}
  {#if other.length}
    {#if pinned.length}
      <h2 class="m-0 mt-6 px-[10px] pb-1.5 text-[11.5px] font-semibold text-muted">Other projects</h2>
    {/if}
    <ul class="m-0 list-none p-0" aria-label={pinned.length ? "Other projects" : "Project list"}>
      {@render rows(other, false)}
    </ul>
  {/if}
</div>

<style>
  .project-row {
    /* Center the menu and GitHub mark on the two text lines at 17px and 39px. */
    grid-template-columns: minmax(0, 1fr) var(--ui-control-height);
    grid-template-rows: 28px 25px;
    padding-right: 1px;
  }
  .project-row:hover { background: color-mix(in srgb, var(--ui-foreground) 6%, transparent); }
  .project-row.selected { background: color-mix(in srgb, var(--ui-fill) 17%, transparent); }
  .selected :global(.github-indicator), .selected strong { color: color-mix(in srgb, var(--ui-accent) 85%, var(--ui-foreground)); }
  .project-row.editing { display: block; padding: 0 2px 0 0; }

  .project-row :global(.project-open) {
    display: flex;
    align-items: center;
    gap: 10px;
    grid-area: 1 / 1 / -1 / 2;
    padding: 0 0 0 46px;
    background: transparent;
    border-color: transparent;
  }

  .project-row :global(.project-icon) {
    position: absolute;
    top: 50%;
    left: 7px;
    translate: 0 -50%;
    z-index: 1;
    border-radius: 9px;
  }

  @container sidebar (width < 191px) {
    .project-row :global(.project-icon) { display: none; }
    .project-row :global(.project-open) { padding-left: 9px; }
    .project-list h2 { padding-left: 9px; }
  }

  /* Keep the reorder target in the gutter, separate from the icon button. */
  .project-row :global(.project-grip) {
    position: absolute;
    z-index: 1;
    top: 50%;
    left: -9px;
    width: 16px;
    --ui-icon-size: 12px;
    outline-offset: -2px;
    translate: 0 -50%;
    opacity: 0;
  }
  .project-row:hover :global(.project-grip) { opacity: 1; }
  .project-row :global(.project-grip:is(:hover, :focus-visible, :active)) { opacity: 1; background: var(--ui-hover); }
  .project-row :global(.project-actions) { display: grid; grid-area: 1 / 2; }
  /* Keep the actions and repository hit areas separate within the two-line row. */
  .project-row :global(.project-actions > button) {
    position: relative;
    isolation: isolate;
    min-height: 0;
    height: 28px;
    padding-top: 6px;
    border: 0;
    border-radius: 0;
    background: transparent;
    outline: none;
  }
  .project-row :global(.project-actions > button)::before {
    content: "";
    position: absolute;
    inset: 6px 3px 1px;
    z-index: -1;
    border-radius: 6px;
  }
  .project-row :global(.project-actions > button:focus-visible)::before {
    outline: 2px solid var(--ui-accent);
  }
  .project-row :global(.project-actions > button[aria-disabled="false"]:is(:hover, :focus-visible))::before {
    background-color: color-mix(in srgb, var(--ui-foreground) 9%, transparent);
  }
  .project-row :global(.project-actions > button[aria-disabled="false"]:is(:active, [aria-expanded="true"]))::before {
    background-color: color-mix(in srgb, var(--ui-foreground) 14%, transparent);
  }
  .project-row :global(.repository-link) {
    position: relative;
    grid-area: 2 / 2;
    place-self: center;
    width: 32px;
    height: 25px;
    min-height: 0;
    padding-bottom: 3px;
    border: 0;
    background: transparent;
    isolation: isolate;
    outline-offset: -2px;
  }
  .project-row :global(.repository-link:hover)::before {
    content: "";
    position: absolute;
    inset: 2px 3px 3px;
    z-index: -1;
    border-radius: 6px;
    background: color-mix(in srgb, var(--ui-foreground) 9%, transparent);
  }
  .project-row :global(.repository-link:hover .github-indicator) { color: var(--ui-accent); }
  .project-row :global(.github-indicator) { pointer-events: none; }
  .project-row :global(.github-indicator svg) { width: 14px; height: 14px; }
  @media (hover: hover) {
    .project-row:not(:hover, :focus-within, .selected) :global(.project-actions > button) { opacity: 0; }
  }
  @media (prefers-reduced-motion: no-preference) {
    .project-row, .project-row :global(.project-actions > button)::before { transition: background-color 160ms; }
  }
</style>
