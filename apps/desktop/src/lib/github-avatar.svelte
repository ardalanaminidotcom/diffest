<script lang="ts">
import type { Snippet } from "svelte";
import { invoke } from "@tauri-apps/api/core";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  url: string | null | undefined;
  children: Snippet;
}
/* eslint-enable @stylistic/key-spacing */

const { url, children }: Properties = $props();
let image = $state("");

$effect(() => {
  image = "";
  if (!url || !url.startsWith("https://avatars.githubusercontent.com/") || !globalThis.URL.canParse(url)) return;
  const source = new globalThis.URL(url);
  source.searchParams.set("s", "64");
  let current = true;
  void invoke<string>("load_markdown_image", {
    url      : source.href,
    automatic: true,
  })
    .then((data) => {
      if (current) image = data;
    })
    .catch(() => { /* Keep the fallback when offline. */ });
  return () => {
    current = false;
  };
});
</script>

{#if image}
  <img src={image} alt="" draggable="false" class="block size-full rounded-[inherit] object-cover" onerror={() => { image = ""; }} />
{:else}
  {@render children()}
{/if}
