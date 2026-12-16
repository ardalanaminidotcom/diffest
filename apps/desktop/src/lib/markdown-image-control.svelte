<script lang="ts">
import { invoke } from "@tauri-apps/api/core";
import { onMount } from "svelte";
import Button from "./ui/button.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  image: HTMLImageElement;
  source: string;
  resolveImage(source: string): string | null;
  downloads: Map<string, Promise<string>>;
}
/* eslint-enable @stylistic/key-spacing */

const { image, source, resolveImage, downloads }: Properties = $props();
const trustedSource = $derived(resolveImage(source));
let loading = $state(false);
let loaded = $state(false);
let error = $state("");
let visible = $state(false);
let placeholder = $state<HTMLSpanElement>();
let attempted: string | null = null;

function showError(reason: unknown): void {
  image.hidden = true;
  image.removeAttribute("src");
  loaded = false;
  error = typeof reason === "string" ? reason : "The image could not be displayed.";
}

function onDecodeError(): void {
  showError(null);
}

async function load(url: string, automatic: boolean): Promise<void> {
  attempted = url;
  loading = true;
  error = "";
  const request = {
    url,
    automatic,
  };
  const download = downloads.get(url) ?? invoke<string>("load_markdown_image", request);
  downloads.set(url, download);
  try {
    const preview = await download;
    if (!image.isConnected) return;
    image.src = preview;
    image.hidden = false;
    loaded = true;
  } catch (error_) {
    showError(error_);
  } finally {
    if (downloads.get(url) === download) downloads.delete(url);
    loading = false;
  }
}

$effect(() => {
  if (visible && trustedSource && !loaded && !loading && attempted !== trustedSource) void load(trustedSource, true);
});

onMount(() => {
  let observer: IntersectionObserver | null = null;
  if (placeholder && typeof globalThis.IntersectionObserver === "function") {
    observer = new globalThis.IntersectionObserver((entries) => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      visible = true;
      observer?.disconnect();
    });
    observer.observe(placeholder);
  } else {
    visible = true;
  }
  image.addEventListener("error", onDecodeError);
  return () => {
    observer?.disconnect();
    image.removeEventListener("error", onDecodeError);
  };
});
</script>

<span bind:this={placeholder} hidden={loaded}>
  <Button variant="text" disabled={loading} onclick={() => void load(trustedSource ?? source, trustedSource !== null)}>
    {image.alt ? `Load image · ${ image.alt }` : "Load image"}
  </Button>
  <span role="status">{loading ? " Loading image…" : error ? ` ${ error } ` : ""}</span>
  {#if error}<a href={source}>Open in browser</a>{/if}
</span>
