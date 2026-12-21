<script module lang="ts">
export const repositoryLinkError = "Couldn’t open GitHub in your browser.";
</script>

<script lang="ts">
import { invoke } from "@tauri-apps/api/core";
import GitHubIndicator from "./github-indicator.svelte";
import Button from "./ui/button.svelte";

interface Properties {
  repository: string;
  onfailure(failed: boolean): void;
}

const { repository, onfailure }: Properties = $props();
const label = $derived(`Open ${ repository } on GitHub`);

async function openRepository(): Promise<void> {
  onfailure(false);
  try {
    await invoke("open_external_url", { url: `https://github.com/${ repository }` });
  } catch {
    onfailure(true);
  }
}
</script>

<Button variant="quiet" class="repository-link group grid size-[32px] min-h-0 shrink-0 place-items-center border-0 bg-transparent
  p-0 -outline-offset-2 enabled:hover:bg-transparent enabled:active:bg-transparent"
  aria-label={label} title={label} onclick={() => void openRepository()}>
  <span class="highlight pointer-events-none grid h-[21px] w-[26px] place-items-center rounded-[6px] motion-safe:transition-colors
    group-hover:bg-foreground/9 group-focus-visible:bg-foreground/9 group-active:bg-foreground/14">
    <GitHubIndicator {repository} />
  </span>
</Button>

<style>
  .highlight :global(svg) { width: 14px; height: 14px; }
  :global(.repository-link:is(:hover, :focus-visible)) .highlight :global(.github-indicator) { color: var(--ui-accent); }
</style>
