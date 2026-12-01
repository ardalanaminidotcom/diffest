<script lang="ts">
import type { DiffLayout } from "../revisions.js";
import Button from "./button.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  value: DiffLayout;
  label: string;
  disabled: boolean;
  onselect(layout: DiffLayout): void;
}
/* eslint-enable @stylistic/key-spacing */

const { value, label, disabled, onselect }: Properties = $props();
</script>

<div class="ui-segmented" role="group" aria-label={label}>
  <Button variant="segment" aria-pressed={value === "unified"} {disabled} onclick={() => onselect("unified")}>Unified</Button>
  <Button variant="segment" aria-pressed={value === "split"} {disabled} onclick={() => onselect("split")}>Split</Button>
</div>
