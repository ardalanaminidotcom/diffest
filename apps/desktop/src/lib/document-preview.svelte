<script lang="ts">
import MarkdownDocument from "./markdown-document.svelte";
import Button from "./ui/button.svelte";

interface Properties {
  name: string;

  format: "markdown" | "svg";

  text: string | undefined;
}

const { name, format, text }: Properties = $props();
let viewer = $state<HTMLDialogElement>();
let failed = $state(false);
</script>

<div class="bg-canvas px-6 py-4 font-sans text-[13px] leading-normal text-foreground whitespace-normal">
  {#if !text || failed}
    <p class="m-0 text-muted" role="status">Preview unavailable. Choose Source to see the changes.</p>
  {:else if format === "markdown"}
    <MarkdownDocument source={text} fileName={name} />
  {:else}
    {@const url = `data:image/svg+xml;charset=utf-8,${ encodeURIComponent(text) }`}
    <!-- Repository SVGs stay in an image context, including in the enlarged view. -->
    <Button variant="quiet" class="block h-auto w-full cursor-zoom-in" aria-label="Expand SVG" onclick={() => viewer?.showModal()}>
      <img class="h-48 max-w-full object-contain" src={url} alt={name} onerror={() => { failed = true; }} />
    </Button>
    <dialog class="rounded-xl border border-divider bg-canvas p-4 text-foreground backdrop:bg-black/35"
      aria-label={name} bind:this={viewer}>
      <form method="dialog" class="flex items-center justify-between gap-4">
        <strong class="truncate">{name}</strong>
        <Button type="submit">Close</Button>
      </form>
      <img class="mt-4 h-[70vh] w-[75vw] object-contain" src={url} alt={name} />
    </dialog>
  {/if}
</div>
