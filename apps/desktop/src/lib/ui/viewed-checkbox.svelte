<script lang="ts">
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import check from "@iconify-icons/lucide/check";
import minus from "@iconify-icons/lucide/minus";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  label: string;
  title?: string;
  checked: boolean;
  mixed?: boolean;
  disabled: boolean;
  onchange(checked: boolean): void;
}
/* eslint-enable @stylistic/key-spacing */

let { label, title, checked, mixed = false, disabled, onchange }: Properties = $props();
let input: HTMLInputElement | undefined = $state();

$effect(() => {
  if (input) input.indeterminate = mixed;
});

function toggle(checkbox: HTMLInputElement): void {
  const next = checkbox.checked;

  // Keep showing the saved state until the review accepts the change.
  checkbox.checked = checked;
  checkbox.indeterminate = mixed;
  if (!disabled) onchange(next);
}
</script>

<span class="ui-checkbox-control">
  <input class="ui-checkbox focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    type="checkbox" {checked} aria-disabled={disabled} bind:this={input}
    aria-label={label} title={title ?? (checked ? "Clear viewed mark" : "Mark as viewed")}
    onchange={event => toggle(event.currentTarget)} />
  <Icon icon={mixed ? minus : check} class="ui-checkbox-check" aria-hidden="true" />
</span>
