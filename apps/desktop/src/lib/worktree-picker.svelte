<script lang="ts">
import type { Project } from "./revisions.js";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import panelsTopLeft from "@iconify-icons/lucide/panels-top-left";
import Picker from "./ui/picker.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  project: Project;
  checkout: string;
  checkoutLabel(path: string): string;
  busy: boolean;
  onselect(path: string): void;
}
/* eslint-enable @stylistic/key-spacing */

const { project, checkout, checkoutLabel, busy, onselect }: Properties = $props();
const displayValue = $derived(checkout === project.mainCheckout
  ? "Main checkout"
  : checkout.split(/[\\/]/u).at(-1) || checkout);
const groups = $derived([
  {
    label  : "Worktrees",
    choices: project.worktrees.map(worktree => ({
      value : worktree.path,
      label : worktree.branch ?? "Detached HEAD",
      detail: checkoutLabel(worktree.path),
      hint  : worktree.path === project.mainCheckout ? "Main checkout" : "",
      title : worktree.path,
    })),
  },
]);
</script>

<Picker id="worktree-picker" label="Worktree" value={checkout} {groups} disabled={busy} title={checkout}
  {displayValue} class="max-w-[min(20rem,28vw)]" minMenuWidth={286} {onselect}>
  {#snippet icon()}
    <Icon icon={panelsTopLeft} class="ui-icon" aria-hidden="true" />
  {/snippet}
</Picker>
