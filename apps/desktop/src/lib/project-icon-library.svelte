<script lang="ts">
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import check from "@iconify-icons/lucide/check";
import search from "@iconify-icons/lucide/search";
import { untrack } from "svelte";
import { type Catalog, type CustomIcon, colorNames, colors, validIcon } from "./project-icon.js";
import Button from "./ui/button.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
const { catalog, choice, onselect }: {
  catalog: Catalog;
  choice: CustomIcon;
  onselect(value: CustomIcon): void;
} = $props();
/* eslint-enable @stylistic/key-spacing */

const initial = untrack(() => choice);
const featured = [
  ...initial.kind === "lucide" ? [initial.name] : [],
  "folder",
  "folder-git-2",
  "layers",
  "boxes",
  "terminal",
  "code-xml",
  "git-branch",
  "git-pull-request",
  "git-compare-arrows",
  "file-diff",
  "square-terminal",
  "brackets",
  "braces",
  "binary",
  "cpu",
  "database",
  "cloud",
  "server",
  "globe",
  "monitor",
  "smartphone",
  "laptop",
  "zap",
  "rocket",
  "orbit",
  "compass",
  "mountain",
  "map",
  "map-pin",
  "navigation",
  "waypoints",
  "flag",
];
const emojis = [
  "🚀",
  "💻",
  "⚡",
  "🛠️",
  "🎯",
  "💡",
  "✨",
  "🤖",
  "🧪",
  "🧩",
  "🎨",
  "🎧",
  "🌐",
  "🧭",
  "🔥",
  "🌲",
  "🍃",
  "🦊",
  "🐙",
  "🐳",
  "🌙",
  "🌊",
  "📚",
  "📦",
  "🎮",
  "🔐",
  "🪐",
  "☕",
];
const batch = 96;
let limit = $state(batch);
let query = $state("");
const filter = $derived(query.trim().toLowerCase()
  .replaceAll(" ", "-"));
const selected = $derived(choice.kind === "lucide" ? choice.name : "");
const names = $derived([...new Set([...featured, ...Object.keys(catalog)])]
  .filter(name => catalog[name] && name.includes(filter)));
const visible = $derived(names.slice(0, limit));
const tabStop = $derived(visible.includes(selected) ? selected : visible[0]);
const activeEmoji = $derived(choice.kind === "emoji" && emojis.includes(choice.emoji) ? choice.emoji : emojis[0]);

function navigate(event: KeyboardEvent, columns: number): void {
  const button = event.currentTarget as HTMLButtonElement;
  const items = [...button.parentElement?.querySelectorAll("button") ?? []];
  const index = items.indexOf(button);
  const target: Record<string, number> = {
    ArrowDown : index + columns,
    ArrowUp   : index - columns,
    ArrowLeft : index - 1,
    ArrowRight: index + 1,
    Home      : 0,
    End       : items.length - 1,
  };
  const next = target[event.key];
  if (typeof next !== "number") return;
  event.preventDefault();
  items[next]?.focus();
}
</script>

{#if choice.kind === "emoji"}
  <div class="grid grid-cols-7 gap-1" role="group" aria-label="Emoji">
    {#each emojis as emoji}
      <Button variant="quiet" class="w-full text-[20px] [--ui-control-height:40px]" aria-pressed={choice.emoji === emoji}
        tabindex={emoji === activeEmoji ? 0 : -1} onkeydown={event => navigate(event, 7)}
        onclick={() => onselect({ kind: "emoji", emoji })}>{emoji}</Button>
    {/each}
  </div>
  <input class="ui-input mt-3 w-full" placeholder="Paste an emoji" aria-label="Custom emoji"
    value={emojis.includes(choice.emoji) ? "" : choice.emoji} maxlength="32"
    oninput={event => onselect({ kind: "emoji", emoji: event.currentTarget.value.trim() })} />
  {#if !validIcon(choice)}<small class="block text-muted">Enter a single emoji.</small>{/if}
{:else}
  <div class="mb-1 flex justify-between text-[12px]"><strong>Color</strong><span class="text-muted">{choice.color}</span></div>
  <div role="group" aria-label="Icon color" class="mb-3 grid grid-cols-12">
    {#each colorNames as name}
      <Button variant="quiet" title={name} aria-label={name} aria-pressed={name === choice.color}
        tabindex={name === choice.color ? 0 : -1} onkeydown={event => navigate(event, colorNames.length)}
        class="w-full border-0 bg-transparent text-white aria-pressed:bg-transparent aria-pressed:text-white"
        onclick={() => onselect({ ...choice, color: name })}>
        <span class="grid size-[17px] place-items-center rounded-full" style:background={colors[name]}
          style:box-shadow={name === choice.color ? `0 0 0 2px var(--ui-canvas), 0 0 0 3px ${ colors[name] }` : undefined}>
          {#if name === choice.color}<Icon icon={check} class="size-[13px]" />{/if}
        </span>
      </Button>
    {/each}
  </div>
  {#if choice.kind === "letters"}
    <label class="grid gap-1 text-[12px]">Letters
      <input class="ui-input" value={choice.text} maxlength="2" aria-label="Letters" oninput={event => {
        if (choice.kind === "letters") onselect({ ...choice, text: event.currentTarget.value.toUpperCase() });
      }} />
    </label>
    <small class="text-muted">Use one or two letters or numbers.</small>
  {:else}
    <label class="relative block">
      <Icon icon={search} class="ui-icon absolute start-2 top-1/2 -translate-y-1/2 text-muted" />
      <input type="search" class="ui-input w-full ps-[29px] text-[12px]" placeholder="Search Lucide icons" aria-label="Search Lucide icons"
        bind:value={query} oninput={() => { limit = batch; }} />
    </label>
    {#key filter}
      <div class="mt-3 grid max-h-[151px] grid-cols-8 gap-[3px] overflow-auto overscroll-contain p-[2px]"
        role="group" aria-label="Lucide icons" onscroll={event => {
          const grid = event.currentTarget;
          if (grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 60 && limit < names.length) limit += batch;
        }}>
        {#each visible as name (name)}
          <Button variant="quiet" class="w-full outline-offset-[-2px] [--ui-control-height:35px]" title={name} aria-label={name}
            aria-pressed={name === selected} tabindex={name === tabStop ? 0 : -1} onkeydown={event => navigate(event, 8)}
            onclick={() => { if (choice.kind === "lucide") onselect({ ...choice, name }); }}>
            <Icon icon={{ width: 24, height: 24, ...catalog[name] }} class="size-[18px]" />
          </Button>
        {:else}
          <p class="col-span-full text-center text-muted" role="status">No matching icons</p>
        {/each}
      </div>
    {/key}
  {/if}
{/if}
