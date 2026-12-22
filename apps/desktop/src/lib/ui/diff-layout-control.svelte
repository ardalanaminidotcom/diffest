<script lang="ts">
import type { DiffLayout } from "../revisions.js";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import columns from "@iconify-icons/lucide/columns-2";
import rows from "@iconify-icons/lucide/rows-2";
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
  <Button variant="segment" title="Unified" aria-pressed={value === "unified"} {disabled} onclick={() => onselect("unified")}>
    <Icon icon={rows} class="size-[14px]" aria-hidden="true" /><span class="toolbar-label">Unified</span>
  </Button>
  <Button variant="segment" title="Split" aria-pressed={value === "split"} {disabled} onclick={() => onselect("split")}>
    <Icon icon={columns} class="size-[14px]" aria-hidden="true" /><span class="toolbar-label">Split</span>
  </Button>
</div>
