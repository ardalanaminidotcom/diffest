<script lang="ts">
import type { HTMLButtonAttributes } from "svelte/elements";

interface Properties extends HTMLButtonAttributes {
  variant?: "default" | "primary" | "icon" | "quiet" | "row" | "tab" | "segment" | "text";
  element?: HTMLButtonElement;
}

let {
  variant = "default", element = $bindable(), class: classes, type = "button", children, ...attributes
}: Properties = $props();
</script>

<button {...attributes} {type} class={["ui-button", `ui-button-${ variant }`, classes]} bind:this={element}>
  {@render children?.()}
</button>
