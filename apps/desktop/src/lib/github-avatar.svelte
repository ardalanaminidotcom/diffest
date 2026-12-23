<script lang="ts">
import { invoke } from "@tauri-apps/api/core";
import { type Snippet, onDestroy } from "svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  url: string | null | undefined;
  children: Snippet;
}
/* eslint-enable @stylistic/key-spacing */

const { url, children }: Properties = $props();
let image = $state("");
let currentSource: URL | null = null;

function clearAvatar(): void {
  currentSource = null;
  image = "";
}

$effect(() => {
  if (!url || !url.startsWith("https://avatars.githubusercontent.com/") || !globalThis.URL.canParse(url)) {
    clearAvatar();
    return;
  }
  const source = new globalThis.URL(url);
  source.searchParams.set("s", "64");

  // Reuse the same URL across refreshes. Object identity below guards against late responses.
  if (currentSource?.href === source.href) return;

  currentSource = source;
  image = "";
  void invoke<string>("load_markdown_image", {
    url      : source.href,
    automatic: true,
  })
    .then((data) => {
      if (currentSource === source) image = data;
    })
    .catch(() => {
      if (currentSource === source) clearAvatar();
    });
});

onDestroy(clearAvatar);
</script>

{#if image}
  <img src={image} alt="" draggable="false" class="block size-full rounded-[inherit] object-cover" onerror={clearAvatar} />
{:else}
  {@render children()}
{/if}
