<script lang="ts">
import type { Project } from "./revisions.js";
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
    <svg class="ui-icon" aria-hidden="true" viewBox="0 0 16 16">
      <rect x="2" y="3" width="9" height="7" rx="1.5" /><path d="M5 12.5h7.5A1.5 1.5 0 0 0 14 11V6" />
    </svg>
  {/snippet}
</Picker>
