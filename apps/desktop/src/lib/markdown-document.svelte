<script lang="ts">
import { invoke } from "@tauri-apps/api/core";
import { showMarkdownImages } from "./markdown-images.js";
import { type FindMarkdownReferences, renderMarkdown } from "./markdown.js";
import Button from "./ui/button.svelte";

interface Properties {
  source: string;

  fileName?: string;

  baseUrl?: string;

  resolveImage?(source: string): string | null;

  findReferences?: FindMarkdownReferences;
}

const { source, fileName, baseUrl, resolveImage, findReferences }: Properties = $props();
let showSource = $state(false);
let linkError = $state("");
const rendered = $derived(renderMarkdown(source, baseUrl, findReferences));

function openLink(event: MouseEvent): void {
  if (event.type === "auxclick" && event.button !== 1) return;
  if (!(event.target instanceof globalThis.Element) || !(event.currentTarget instanceof globalThis.HTMLElement)) return;
  const href = event.target.closest("a[href]")?.getAttribute("href");
  if (!href) return;

  event.preventDefault();
  if (href.startsWith("#")) {
    const anchor = event.currentTarget.querySelector<HTMLElement>(`#${ globalThis.CSS.escape(href.slice(1)) }`);
    if (anchor) {
      anchor.tabIndex = -1;
      anchor.focus({ preventScroll: true });
      anchor.scrollIntoView({ block: "nearest" });
    }
    return;
  }

  linkError = "";
  void invoke("open_external_url", { url: href }).catch(() => {
    linkError = "Diffest could not open the link in your browser.";
  });
}

function showDocument(element: HTMLElement): () => void {
  element.replaceChildren(rendered?.cloneNode(true) ?? source);

  const removeImages = showMarkdownImages(element, sourceUrl => resolveImage?.(sourceUrl) ?? null);
  element.addEventListener("click", openLink);
  element.addEventListener("auxclick", openLink);
  return () => {
    removeImages();
    element.removeEventListener("click", openLink);
    element.removeEventListener("auxclick", openLink);
  };
}
</script>

<section class="text-[14px]" class:mt-3={!fileName} aria-label={fileName ?? "Description"}>
  {#if !fileName}
    <div class="flex items-center justify-between gap-2">
      <h3 class="m-0 text-[0.9rem]">Description</h3>
      <Button variant="text" aria-pressed={showSource} onclick={() => { showSource = !showSource; }}>
        {showSource ? "Show preview" : "Markdown source"}
      </Button>
    </div>
  {/if}
  <div class="markdown-document mt-1 min-w-0 wrap-anywhere" class:whitespace-pre-wrap={rendered === null}
    hidden={showSource} {@attach showDocument}></div>
  {#if showSource}<pre class="markdown-source mt-1" aria-label="Markdown source">{source}</pre>{/if}
  {#if linkError}<p class="m-0 mt-2 text-removed-ink" role="alert">{linkError}</p>{/if}
</section>

<style>
  .markdown-document {
    font-size: 14px;
    line-height: 1.65;
  }

  .markdown-document :global(:is(h1, h2, h3, h4, h5, h6)) {
    margin-block: 1.5em 0.4em;
    font-size: 1em;
    font-weight: 650;
  }

  .markdown-document :global(:is(h1, h2)) {
    font-size: 1.12em;
  }

  .markdown-document :global(:is(p, ul, ol, dl)) {
    margin-block: 0.5em;
  }

  .markdown-document :global(:is(ol, ul)) {
    padding-inline-start: 1.6em;
  }

  .markdown-document :global(a[href]) {
    color: var(--ui-accent);
    text-decoration: underline;
    text-underline-offset: 0.13em;
  }

  .markdown-document :global(.task-list-container) {
    list-style: none;
    padding-inline-start: 0.2em;
  }

  .markdown-document :global(input[type="checkbox"]) {
    margin-inline-end: 0.4em;
    vertical-align: -0.12em;
    accent-color: var(--ui-accent);
  }

  .markdown-document :global(:is(blockquote, details, pre, code)),
  .markdown-source {
    background: var(--ui-toolbar);
  }

  .markdown-document :global(code) {
    font-family: var(--font-mono);
    font-size: 0.92em;
    border-radius: 0.25em;
    padding: 0.08em 0.3em;
  }

  .markdown-document :global(pre code) {
    padding: 0;
    font-size: inherit;
  }

  .markdown-document :global(pre),
  .markdown-source {
    box-sizing: border-box;
    max-width: 100%;
    overflow-x: auto;
    border: 1px solid var(--ui-divider);
    border-radius: 0.35rem;
    padding: 0.55em 0.65em;
    font-family: var(--font-mono);
    font-size: 0.85em;
    tab-size: 2;
  }

  .markdown-source {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .markdown-document :global(blockquote) {
    margin-inline: 0;
    border-inline-start: 2px solid var(--ui-accent);
    padding: 0.15em 0.6em;
  }

  .markdown-document :global(details) {
    margin-block: 0.5em;
    border: 1px solid var(--ui-divider);
    border-radius: 0.35rem;
    padding: 0.35em 0.6em;
  }

  .markdown-document :global(summary) {
    cursor: pointer;
    font-weight: 600;
  }

  .markdown-document :global(.markdown-table) {
    max-width: 100%;
    overflow-x: auto;
    margin-block: 0.5em;
  }

  .markdown-document :global(table) {
    width: 100%;
    border-collapse: collapse;
  }

  .markdown-document :global(:is(th, td)) {
    border: 1px solid var(--ui-divider);
    padding: 0.3em 0.5em;
    text-align: start;
  }

  .markdown-document :global(th) {
    background: var(--ui-toolbar);
  }

  .markdown-document :global(.markdown-align-left) {
    text-align: left;
  }

  .markdown-document :global(.markdown-align-center) {
    text-align: center;
  }

  .markdown-document :global(.markdown-align-right) {
    text-align: right;
  }

  .markdown-document :global(img) {
    max-width: 100%;
    object-fit: contain;
  }

  .markdown-document :global(hr) {
    margin-block: 0.9em;
    border: 0;
    border-block-start: 1px solid var(--ui-divider);
  }

  .markdown-document :global(.footnotes) {
    color: var(--ui-muted);
    font-size: 0.85em;
  }
</style>
