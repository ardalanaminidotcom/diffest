<script lang="ts">
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import check from "@iconify-icons/lucide/check";
import minus from "@iconify-icons/lucide/minus";
import { on } from "svelte/events";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  label: string;
  checked: boolean;
  mixed?: boolean;
  disabled: boolean;
  onchange(checked: boolean): void;
}
/* eslint-enable @stylistic/key-spacing */

let { label, checked, mixed = false, disabled, onchange }: Properties = $props();
let input: HTMLInputElement | undefined = $state();

$effect(() => {
  if (input) input.indeterminate = mixed;
});

function toggle(event: MouseEvent): void {
  event.preventDefault();
  event.stopPropagation();
  if (!disabled) onchange(!checked);
}
$effect(() => {
  if (input) return on(input, "click", toggle);
});
</script>

<span class="ui-checkbox-control">
  <input class="ui-checkbox focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    type="checkbox" {checked} aria-disabled={disabled} bind:this={input}
    aria-label={`Viewed: ${ label }`} title={checked ? "Clear viewed mark" : "Mark as viewed"} />
  <Icon icon={mixed ? minus : check} class="ui-checkbox-check" aria-hidden="true" />
</span>
