<script module lang="ts">
export type GitAction = "fetch" | "pull" | "rebase";
</script>

<script lang="ts">
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import download from "@iconify-icons/lucide/download";
import Button from "./ui/button.svelte";
import Picker, { type ChoiceGroup } from "./ui/picker.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  busy: boolean;
  canPull: boolean;
  onaction(action: GitAction): void;
}
/* eslint-enable @stylistic/key-spacing */

const { busy, canPull, onaction }: Properties = $props();
const groups: ChoiceGroup[] = $derived([
  {
    choices: [
      {
        value: "fetch",
        label: "Fetch",
        hint : "Default",
      },
      {
        value   : "pull",
        label   : "Pull",
        disabled: !canPull,
        detail  : canPull ? "" : "Requires a checked-out branch",
      },
      {
        value   : "rebase",
        label   : "Pull Rebase",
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
  <Button id="fetch-branches" class="ui-split-button-main inline-flex items-center gap-1.5" disabled={busy} onclick={() => onaction("fetch")}>
    <Icon icon={download} class="ui-icon" aria-hidden="true" />
    Fetch
  </Button>
  <Picker id="git-actions" label="Git actions" value="" {groups} disabled={busy} iconOnly actionMenu minMenuWidth={152} onselect={select} />
</div>
