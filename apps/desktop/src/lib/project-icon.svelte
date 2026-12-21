<script lang="ts">
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import check from "@iconify-icons/lucide/check";
import folder from "@iconify-icons/lucide/folder";
import rotateCcw from "@iconify-icons/lucide/rotate-ccw";
import x from "@iconify-icons/lucide/x";
import { invoke } from "@tauri-apps/api/core";
import { type Snippet, onMount } from "svelte";
import GitHubAvatar from "./github-avatar.svelte";
import ProjectIconLibrary from "./project-icon-library.svelte";
import {
  type Catalog, type Choice, type IconFile, type ProjectIcons, colors, loadCatalog, validIcon,
} from "./project-icon.js";
import { type Project, isGitHubOnlyProject } from "./revisions.js";
import Button from "./ui/button.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  project: Project;
  busy: boolean;
  editing: boolean;
  onedit(open: boolean): void;
}

/* eslint-enable @stylistic/key-spacing */

const { project, busy, editing, onedit }: Properties = $props();
const owner = $derived(isGitHubOnlyProject(project) ? project.githubRepository.fullName.split("/")[0] : null);
let files = $state.raw<IconFile[]>([]);

// These files are outside the list of automatic candidates. Cancel must restore the saved one.
let selected = $state.raw<IconFile | null>(null);
let picked = $state.raw<IconFile | null>(null);
const options = $derived([...files, ...selected ? [selected] : [], ...picked ? [picked] : []]);
let saved = $state.raw<Choice>(null);
let draft = $state.raw<Choice>(null);
let loading = $state(true);
let saving = $state(false);
let message = $state("");
let unreadable = $state("");
let trigger = $state<HTMLButtonElement>();
let catalog = $state.raw<Catalog>({});
let dialog = $state<HTMLDialogElement>();
const tabs = {
  project: "Project",
  lucide : "Lucide",
  emoji  : "Emoji",
  letters: "Letters",
} as const;
const previews = new Map<string, Choice>();
const custom = $derived(draft?.kind === "file" || draft?.kind === "image" ? null : draft);
const tab = $derived(custom?.kind ?? "project");
const selectedPath = $derived(draft?.kind === "file" ? draft.path : null);
const missingFile = $derived(selectedPath && !options.some(item => item.path === selectedPath));
const missing = $derived(draft?.kind === "image" ? draft.src === unreadable : Boolean(missingFile));

$effect(() => {
  if (draft?.kind !== "lucide" || catalog.folder) return;
  void loadCatalog()
    .then((icons) => {
      catalog = icons;
    })
    .catch((error) => {
      message = String(error);
    });
});

function selectTab(name: string): void {
  if (tab === name) return;
  previews.set(tab, draft);
  if (name === "project" || previews.has(name)) {
    draft = previews.get(name) ?? null;
    return;
  }
  if (name === "emoji") {
    draft = {
      kind : "emoji",
      emoji: "🚀",
    };
    return;
  }
  const color = draft && "color" in draft ? draft.color : "Blue";
  draft = name === "letters"
    ? {
        kind: "letters",
        text: project.name.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() ?? "",
        color,
      }
    : {
        kind: "lucide",
        name: "folder-git-2",
        color,
      };
}

async function load(): Promise<void> {
  try {
    const result = await invoke<ProjectIcons>("project_icons", { projectId: project.id });
    files = result.files;
    selected = result.selected;
    saved = result.choice;
    if (saved && "color" in saved && !Object.hasOwn(colors, saved.color)) {
      saved = {
        ...saved,
        color: "Blue",
      };
    }
    draft = saved;
  } catch (error) {
    message = String(error);
  } finally {
    loading = false;
  }
}

onMount(() => void load());

async function chooseImage(): Promise<void> {
  message = "";
  loading = true;
  try {
    const file = await invoke<IconFile | null>("choose_project_icon", { projectId: project.id });
    if (!file || !editing) return;
    if (file.external) {
      draft = {
        kind: "image",
        name: file.path,
        src : file.src,
      };
    } else {
      const index = files.findIndex(item => item.path === file.path);
      if (index !== -1) files = files.with(index, file);
      else if (file.path === selected?.path) selected = file;
      else picked = file;
      draft = {
        kind: "file",
        path: file.path,
      };
    }
  } catch (error) {
    message = String(error);
  } finally {
    loading = false;
  }
}

function position(): void {
  if (!dialog) return;
  const row = trigger?.closest(".project-row")?.getBoundingClientRect();
  if (!row) return;
  const gap = 10;
  dialog.style.left = `${ Math.min(row.right + gap, globalThis.innerWidth - dialog.offsetWidth - gap) }px`;
  dialog.style.top = `${ Math.max(gap, Math.min(row.top - gap, globalThis.innerHeight - dialog.offsetHeight - gap)) }px`;
}

$effect(() => {
  if (!dialog) return;
  dialog.showModal();
  position();
  const observer = new globalThis.ResizeObserver(position);
  observer.observe(dialog);
  return () => observer.disconnect();
});

function close(): void {
  if (saving) return;
  draft = saved;
  picked = null;
  previews.clear();
  message = "";
  dialog?.close();
  onedit(false);
}

async function save(): Promise<void> {
  saving = true;
  message = "";
  try {
    await invoke("save_project_icon", {
      projectId: project.id,
      choice   : draft,
    });
    selected = [picked, selected].find(file => file?.path === selectedPath) ?? null;
    saved = draft;
  } catch (error) {
    message = String(error);
    return;
  } finally {
    saving = false;
  }
  close();
}

function toolbarIcon(): Snippet {
  // eslint-disable-next-line no-undef -- Svelte defines this snippet in the template below.
  return compactMark;
}

export { toolbarIcon };
</script>

<svelte:window onresize={position} />

{#snippet fallback(compact: boolean)}
  <span class="grid size-full place-items-center rounded-[inherit] bg-group text-muted">
    <Icon icon={folder} class={["block", compact ? "size-[16px]" : "size-[19px]"]} aria-hidden="true" />
  </span>
{/snippet}

{#snippet compactMark()}
  {@render mark(saved, true)}
{/snippet}

{#snippet mark(choice: Choice, compact = false)}
  {@const file = choice?.kind === "file" ? options.find(item => item.path === choice.path) : files[0]}
  {@const src = choice?.kind === "image" ? choice.src : file?.src}
  <span class={["grid shrink-0 place-items-center rounded-[28%]", compact ? "size-[22px] text-[11px]" : "size-[27px]"]}
    aria-hidden="true">
    {#if choice?.kind === "emoji"}
      <span class={["leading-none", compact ? "text-[17px]" : "text-[21px]"]}>{validIcon(choice) ? choice.emoji : "·"}</span>
    {:else if choice?.kind === "lucide" || choice?.kind === "letters"}
      <span class="paint grid size-full place-items-center rounded-[inherit]" style:--paint={colors[choice.color]}>
        {#if choice.kind === "letters"}
          <strong>{choice.text || "·"}</strong>
        {:else if catalog[choice.name]}
          <Icon icon={{ width: 24, height: 24, ...catalog[choice.name] }} class={compact ? "size-[14px]" : "size-[17px]"} />
        {:else}
          <Icon icon={folder} class={compact ? "size-[14px]" : "size-[17px]"} />
        {/if}
      </span>
    {:else if src?.startsWith("data:image/") && src !== unreadable}
      <img {src} alt="" draggable="false" class="block size-full rounded-[inherit] object-contain"
        onerror={() => {
          files = files.filter(item => item.src !== src);
          if (selected?.src === src) selected = null;
          if (picked?.src === src) picked = null;
          unreadable = src;
        }} />
    {:else if !choice && owner && !loading}
      <GitHubAvatar url={`https://avatars.githubusercontent.com/${ encodeURIComponent(owner) }`}>
        {@render fallback(compact)}
      </GitHubAvatar>
    {:else}
      {@render fallback(compact)}
    {/if}
  </span>
{/snippet}

<Button variant="quiet" class="project-icon" disabled={busy} title={`Change icon for ${ project.name }`}
  bind:element={trigger} aria-haspopup="dialog" aria-label={`Change icon for ${ project.name }`} onclick={() => onedit(true)}>
  {@render mark(editing ? draft : saved)}
</Button>

{#if editing}
  <dialog bind:this={dialog} aria-label={`Project icon for ${ project.name }`}
    class="fixed m-0 box-border max-h-[calc(100dvh-20px)] w-[346px] max-w-[calc(100vw-20px)] overflow-auto
      rounded-[14px] border border-divider bg-canvas p-0 text-foreground backdrop:bg-transparent"
    oncancel={event => { event.preventDefault(); close(); }}
    onkeydown={event => { if (event.key === "Escape") event.stopPropagation(); }}
    onpointerdown={event => { if (event.target === dialog) close(); }}>
    <div>
      <header class="flex items-center gap-[10px] p-[15px]">
        {@render mark(draft)}
        <div class="min-w-0 flex-1">
          <strong class="block truncate text-[15px]">{project.name}</strong>
          <span class="text-[12px] text-muted">{draft?.kind === "lucide" ? `Lucide · ${ draft.name }` : "Project icon"}</span>
        </div>
        <Button variant="quiet" aria-label="Close picker" onclick={close}><Icon icon={x} class="ui-icon" /></Button>
      </header>
      <fieldset disabled={loading || saving} class="m-0 min-w-0 border-0 px-[15px] pt-0 pb-[15px]">
        <div class="ui-segmented mb-4 w-full grid-cols-4 [&>button]:px-1" role="group" aria-label="Icon source">
          {#each Object.entries(tabs) as [name, label]}
            <Button variant="segment" aria-pressed={tab === name} onclick={() => selectTab(name)}>{label}</Button>
          {/each}
        </div>
        {#if custom}
          <ProjectIconLibrary {catalog} choice={custom} onselect={next => { draft = next; }} />
        {:else}
          <Button variant="row" class="source" aria-pressed={!draft} onclick={() => { draft = null; }}>
            {@render mark(null)}
            <span class="min-w-0 flex-1"><strong>Automatic</strong>
              <small class="block truncate text-muted">{files[0]?.path ?? (owner ? "GitHub owner avatar" : "Default folder")}</small>
            </span>
            {#if !draft}<Icon icon={check} class="ui-icon" />{/if}
          </Button>
          {#if missing}
            <p class="my-2 text-[12px] wrap-anywhere text-muted" role="alert">
              Couldn’t load the selected icon. Choose another image or use Automatic.
            </p>
          {:else if draft?.kind === "image"}
            <div class="flex items-center gap-[11px] p-[9px]">
              {@render mark(draft)}
              <span class="min-w-0 flex-1 text-[12.5px]">
                <strong class="block truncate">{draft.name}</strong>
                <small class="block text-muted">Local copy</small>
              </span>
              <Icon icon={check} class="ui-icon" />
            </div>
          {/if}
          <Button class="mt-2 w-full" onclick={() => void chooseImage()}>Choose image…</Button>
          {#if options.length}
            <h4 class="mt-4 mb-1 text-[12px] text-muted">Choose a file</h4>
            {#each options as file (file.path)}
              {@const choice = { kind: "file" as const, path: file.path }}
              <Button variant="row" class="source" title={file.path} aria-pressed={selectedPath === file.path}
                onclick={() => { draft = choice; }}>
                {@render mark(choice)}
                <span class="min-w-0 flex-1">
                  <strong class="block truncate">{file.path.split("/").at(-1)}</strong>
                  <small class="block truncate text-muted">{file.path.split("/").slice(0, -1).join("/") || "Project root"}</small>
                </span>
                {#if selectedPath === file.path}<Icon icon={check} class="ui-icon" />{/if}
              </Button>
            {/each}
          {/if}
        {/if}
      </fieldset>
      {#if message}<p class="mx-[15px] text-removed-ink" role="alert">{message}</p>{/if}
      <footer class="flex items-center justify-end gap-2 border-bs border-divider px-[15px] py-3">
        {#if draft}
          <Button variant="text" class="me-auto inline-flex items-center gap-1 text-[12px] no-underline" disabled={saving}
            onclick={() => { previews.set(tab, draft); draft = null; }}><Icon icon={rotateCcw} class="size-[13px]" />Automatic</Button>
        {/if}
        <Button disabled={saving} onclick={close}>Cancel</Button>
        <Button variant="primary" disabled={saving || loading || missing || !validIcon(draft)} onclick={() => void save()}>Done</Button>
      </footer>
    </div>
  </dialog>
{/if}

<style>
  .paint {
    color: var(--ui-symbol-ink);
    background: linear-gradient(160deg, color-mix(in srgb, var(--paint), white 14%), var(--paint));
    box-shadow: var(--ui-symbol-shadow);
  }

  dialog :global(.source) {
    display: flex;
    align-items: center;
    gap: 11px;
    width: 100%;
    padding: 9px;
    border-radius: 9px;
    font-size: 12.5px;
  }
</style>
