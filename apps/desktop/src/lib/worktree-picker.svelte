<script lang="ts">
import type { Project } from "./revisions.js";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import folderGit from "@iconify-icons/lucide/folder-git-2";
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
  ? "main"
  : checkout.split(/[\\/]/u).at(-1) || checkout);
const groups = $derived([
  {
    label  : "Worktrees",
    choices: project.worktrees.map(worktree => ({
      value : worktree.path,
      label : worktree.branch ?? "Detached HEAD",
      detail: checkoutLabel(worktree.path),
      hint  : worktree.path === project.mainCheckout ? "Main worktree" : "",
      title : worktree.path,
    })),
  },
]);
</script>

<Picker id="worktree-picker" label="Worktree" value={checkout} {groups} disabled={busy} title={checkout}
  {displayValue} class="max-w-[min(20rem,28vw,45%)] shrink-0" minMenuWidth={286} {onselect}>
  {#snippet icon()}
    <Icon icon={folderGit} class="ui-icon" aria-hidden="true" />
  {/snippet}
</Picker>
