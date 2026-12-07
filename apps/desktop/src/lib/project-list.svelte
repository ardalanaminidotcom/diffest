<script lang="ts">
import type { Project } from "./revisions.js";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import arrowDown from "@iconify-icons/lucide/arrow-down";
import arrowUp from "@iconify-icons/lucide/arrow-up";
import ellipsis from "@iconify-icons/lucide/ellipsis";
import gripVertical from "@iconify-icons/lucide/grip-vertical";
import pin from "@iconify-icons/lucide/pin";
import pinOff from "@iconify-icons/lucide/pin-off";
import trash from "@iconify-icons/lucide/trash-2";
import { tick } from "svelte";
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
  onremove(project: Project): void;
  onpins(ids: number[], announcement: string): Promise<void>;
}

interface DropTarget {
  id: number;
  after: boolean;
}
/* eslint-enable @stylistic/key-spacing */

const {
  projects, pinnedProjectIds, activeProjectId, busy, checkoutLabel, onopen, onpins, onremove,
}: Properties = $props();
const pinned = $derived(pinnedProjectIds.flatMap((id) => {
  const project = projects.find(item => item.id === id);
  return project ? [project] : [];
}));
const other = $derived(projects.filter(project => !pinnedProjectIds.includes(project.id)));
let listElement = $state<HTMLDivElement>();
let dragged = $state<Project | null>(null);
let dropTarget = $state<DropTarget | null>(null);

const actionIcons = {
  pin,
  unpin : pinOff,
  up    : arrowUp,
  down  : arrowDown,
  remove: trash,
};

function actions(index: number): ChoiceGroup[] {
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
        pinChoice,
        ...moveChoices,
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

function select(project: Project, index: number, value: string): void {
  if (value === "remove") onremove(project);
  if (value === "pin") void savePins([...pinnedProjectIds, project.id], project.id, `${ project.name } pinned.`);
  if (value === "unpin") {
    const ids = pinnedProjectIds.filter(id => id !== project.id);
    void savePins(ids, project.id, `${ project.name } unpinned.`);
  }
  if (value === "up" || value === "down") moveByOne(project, index, value === "down");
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

export { focusActions };
</script>

{#snippet rows(items: Project[], isPinned: boolean)}
  {#each items as project, index (project.id)}
    {@const selected = activeProjectId === project.id}
    <li class="not-first:mt-0.5"
      ondragover={event => dragOver(event, project.id, isPinned)}
      ondragleave={event => {
        if (dropTarget?.id !== project.id) return;
        const related = event.relatedTarget;
        if (!(related instanceof globalThis.Node) || !event.currentTarget.contains(related)) dropTarget = null;
      }}
      ondrop={event => drop(event, project.id)}>
      <div class={[
        "relative flex min-w-0 items-center gap-0.5 rounded-(--ui-control-radius) border pe-0.5",
        selected ? "border-selection-border bg-selection" : "border-transparent hover:bg-hover",
        dragged?.id === project.id && "opacity-50",
        dropTarget?.id === project.id && "before:pointer-events-none before:absolute before:inset-x-0 before:z-1 before:h-0.5 before:rounded before:bg-accent",
        dropTarget?.id === project.id && (dropTarget.after ? "before:-bottom-0.5" : "before:-top-0.5"),
      ]}>
        {#if isPinned}
          <Button id={gripId(project.id)} variant="quiet" class="w-5 shrink-0 px-0 enabled:cursor-grab active:cursor-grabbing"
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
        <Button variant="row" class="block min-w-0 flex-1 border-transparent py-1.5 [&[aria-current]]:bg-transparent"
          title={project.mainCheckout ?? project.name} aria-current={selected ? "true" : undefined}
          onclick={() => onopen(project)} disabled={busy || !project.worktrees.length}>
          <strong class="block truncate">{project.name}</strong>
          {#if project.mainCheckout}
            <small class="block truncate text-[0.85rem] text-muted">{checkoutLabel(project.mainCheckout)}</small>
          {/if}
        </Button>
        <Picker id={actionId(project.id)} label={`Actions for ${ project.name }`} value="" groups={actions(isPinned ? index : -1)}
          iconOnly="quiet" actionMenu minMenuWidth={168} disabled={busy} class="shrink-0 [&_button[value=remove]]:text-removed-ink"
          onselect={value => select(project, isPinned ? index : -1, value)}>
          {#snippet icon()}
            <Icon icon={ellipsis} class="ui-icon" aria-hidden="true" />
          {/snippet}
          {#snippet optionIcon(choice)}
            <Icon icon={actionIcons[choice.value as keyof typeof actionIcons]} class="ui-icon" aria-hidden="true" />
          {/snippet}
        </Picker>
      </div>
      {#if project.worktreeError}
        <p class="m-0 px-[0.52rem] text-[0.85rem] wrap-anywhere text-muted">{project.worktreeError}</p>
      {/if}
    </li>
  {/each}
{/snippet}

<div class="project-list overflow-auto overscroll-none px-[0.65rem] py-[0.35rem]" bind:this={listElement}>
  {#if pinned.length}
    <h2 class="m-0 flex items-center gap-1 px-[0.32rem] pb-1 text-[0.85rem] font-semibold text-muted">
      <Icon icon={pin} class="size-3.5 shrink-0" aria-hidden="true" />
      Pinned
    </h2>
    <ul class="m-0 list-none p-0" aria-label="Pinned projects">
      {@render rows(pinned, true)}
    </ul>
  {/if}
  {#if other.length}
    {#if pinned.length}
      <h2 class="m-0 mt-3 px-[0.32rem] pb-1 text-[0.85rem] font-semibold text-muted">Other projects</h2>
    {/if}
    <ul class="m-0 list-none p-0" aria-label={pinned.length ? "Other projects" : "Project list"}>
      {@render rows(other, false)}
    </ul>
  {/if}
</div>
