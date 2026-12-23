<script module lang="ts">
export type GitAction = "fetch" | "pull" | "rebase";
</script>

<script lang="ts">
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import circleAlert from "@iconify-icons/lucide/circle-alert";
import download from "@iconify-icons/lucide/download";
import rotateCw from "@iconify-icons/lucide/rotate-cw";
import Button from "./ui/button.svelte";
import Picker, { type ChoiceGroup } from "./ui/picker.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  busy: boolean;
  syncing: boolean;
  backgroundFetchError: string;
  canPull: boolean;
  upstreamBehind: number;
  onaction(action: GitAction): void;
}
/* eslint-enable @stylistic/key-spacing */

const { busy, syncing, backgroundFetchError, canPull, upstreamBehind, onaction }: Properties = $props();
const showPull = $derived(canPull && upstreamBehind > 0);
const commitUnit = $derived(upstreamBehind === 1 ? "commit" : "commits");
const incomingCommits = $derived(`${ upstreamBehind } ${ commitUnit }`);
const actionTitle = $derived([
  showPull && `Pull ${ incomingCommits }`,
  backgroundFetchError && `Automatic fetch failed: ${ backgroundFetchError }`,
].filter(Boolean).join("\n"));
const groups: ChoiceGroup[] = $derived([
  {
    choices: [
      {
        value: "fetch",
        label: "Fetch",
        hint : showPull ? "" : "Default",
      },
      {
        value   : "pull",
        label   : "Pull",
        hint    : showPull ? "Default" : "",
        disabled: !canPull,
        detail  : canPull ? "" : "Requires a checked-out branch",
      },
      {
        value   : "rebase",
        label   : "Pull (Rebase)",
        disabled: !canPull,
      },
    ],
  },
]);

function select(value: string): void {
  if (value === "fetch") onaction(value);
  else if (canPull && (value === "pull" || value === "rebase")) onaction(value);
}
</script>

<div class="ui-split-button flex shrink-0" role="group" aria-label="Synchronize repository">
  <Button id={showPull ? "pull-branch" : "fetch-branches"}
    class="ui-split-button-main inline-flex items-center gap-1.5 whitespace-nowrap" disabled={busy} aria-busy={syncing}
    title={actionTitle}
    aria-describedby={backgroundFetchError ? "background-fetch-error" : undefined} onclick={() => onaction(showPull ? "pull" : "fetch")}>
    <Icon icon={showPull && !syncing ? download : rotateCw} class={["ui-icon", syncing && "motion-safe:animate-spin"]} aria-hidden="true" />
    {#if showPull}
      <span>Pull {upstreamBehind}<span class="toolbar-label">{` ${ commitUnit }`}</span></span>
    {:else}
      Fetch
    {/if}
    {#if backgroundFetchError}
      <Icon icon={circleAlert} class="ui-icon text-removed-ink" aria-hidden="true" />
    {/if}
  </Button>
  <Picker id="git-actions" label="Git actions" value="" {groups} disabled={busy} iconOnly actionMenu minMenuWidth={152} onselect={select}>
    {#snippet optionIcon(choice)}
      <Icon icon={choice.value === "fetch" ? rotateCw : download} class="ui-icon" aria-hidden="true" />
    {/snippet}
  </Picker>
</div>
<span class="sr-only" role="status">{showPull ? `${ incomingCommits } available to pull.` : ""}</span>
<span id="background-fetch-error" class="sr-only" role="status">{backgroundFetchError ? `Automatic fetch failed: ${ backgroundFetchError }` : ""}</span>
