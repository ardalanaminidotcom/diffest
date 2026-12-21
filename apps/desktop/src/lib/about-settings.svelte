<script lang="ts">
import type { AppUpdate, UpdateStatus } from "./app-update.js";
import Icon from "@iconify/svelte/dist/OfflineIcon.svelte";
import arrowUpRight from "@iconify-icons/lucide/arrow-up-right";
import bookOpen from "@iconify-icons/lucide/book-open";
import bug from "@iconify-icons/lucide/bug";
import circleAlert from "@iconify-icons/lucide/circle-alert";
import circleCheck from "@iconify-icons/lucide/circle-check";
import download from "@iconify-icons/lucide/download";
import history from "@iconify-icons/lucide/history";
import loaderCircle from "@iconify-icons/lucide/loader-circle";
import rotateCw from "@iconify-icons/lucide/rotate-cw";
import { invoke } from "@tauri-apps/api/core";
import Button from "./ui/button.svelte";
import desktopPackage from "../../package.json" with { type: "json" };

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  phase: AppUpdate["phase"];
  status: UpdateStatus;
  percent: number | null;
  error: string;
  disabled: boolean;
  onupdate(): void;
}
/* eslint-enable @stylistic/key-spacing */

const { phase, status, percent, error, disabled, onupdate }: Properties = $props();
const development = $derived(phase === "unavailable" && import.meta.env.DEV);
const repository = "https://github.com/ardalanaminidotcom/diffest";
const links = [
  [history, "Release notes", "/releases"],
  [bookOpen, "Documentation", "#readme"],
  [bug, "Report an issue", "/issues"],
] as const;
let linkError = $state("");

function openLink(event: MouseEvent, url: string): void {
  event.preventDefault();
  linkError = "";
  void invoke("open_external_url", { url }).catch(() => {
    linkError = "Diffest could not open the link in your browser.";
  });
}
</script>

<div class="mt-[18px] mb-[25px] flex items-center gap-[15px]">
  <img src="/favicon.png" alt="" draggable="false" width="63" height="63" />
  <div>
    <h2 class="m-0 text-[23px] leading-[1.28] font-bold tracking-[-0.045em]">Diffest</h2>
    <p class="m-0 mt-[3px] text-[12.5px] text-muted">Version {desktopPackage.version}{development ? " · Development" : ""}</p>
  </div>
</div>
<div class="flex flex-wrap items-center justify-between gap-[14px] border-bs border-divider py-[19px]">
  <div class="flex-[1_1_175px]">
    <h3 class="m-0 text-[13.5px] font-[640] tracking-[-0.012em]">Software updates</h3>
    <div class={["mt-1 flex min-h-[19px] items-center gap-[6px] text-[12.5px]", error ? "text-removed-ink" : "text-muted"]} role="status">
      {#if error}
        <Icon icon={circleAlert} width="15" class="shrink-0" aria-hidden="true" />
      {:else if phase === "current"}
        <Icon icon={circleCheck} width="15" class="text-added-ink" aria-hidden="true" />
      {/if}
      {status.message}
    </div>
    {#if phase === "downloading"}
      <progress class="mt-1 block h-[5px] w-full accent-accent" aria-label="Download progress" max="100" value={percent ?? undefined}></progress>
    {/if}
  </div>
  <Button variant={phase === "available" || phase === "ready" ? "primary" : "default"} {disabled} onclick={onupdate}
    class="flex min-h-[32px] items-center justify-center gap-[7px] px-[13px] text-[12.5px] font-[550] tabular-nums">
    {#if status.working}
      <Icon icon={loaderCircle} width="15" class="motion-safe:animate-spin" aria-hidden="true" />
    {:else if phase === "available"}
      <Icon icon={download} width="15" aria-hidden="true" />
    {:else if phase === "ready" || error}
      <Icon icon={rotateCw} width="14" aria-hidden="true" />
    {/if}
    {status.action}
  </Button>
</div>
{#each links as [icon, label, path] (path)}
  {@const url = repository + path}
  <a href={url} rel="external" onclick={event => openLink(event, url)}
    class="flex items-center gap-[10px] border-bs border-divider py-[13px] text-[12.5px] leading-[20px] font-medium
      text-foreground no-underline hover:text-accent">
    <Icon {icon} width="15" class="text-muted" aria-hidden="true" />
    {label}
    <Icon icon={arrowUpRight} width="13" class="ms-auto text-muted" aria-hidden="true" />
  </a>
{/each}
{#if linkError}<p class="text-removed-ink" role="alert">{linkError}</p>{/if}
