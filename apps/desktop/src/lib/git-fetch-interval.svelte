<script lang="ts">
import { type GitFetchSettings, maxFetchSeconds, minFetchSeconds } from "./project-fetch.js";
import Button from "./ui/button.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  settings: GitFetchSettings;
  projectId: number | null;
  saving: boolean;
  onsave(projectId: number | null, seconds: number | null): Promise<void>;
}
/* eslint-enable @stylistic/key-spacing */

const { settings, projectId, saving, onsave }: Properties = $props();
const override = $derived(projectId === null ? null : settings.projectSeconds[projectId] ?? null);
const effective = $derived(override ?? settings.globalSeconds);
let seconds = $state<number>();
let error = $state("");
let edited = false;
const validPositive = $derived(typeof seconds === "number" && Number.isInteger(seconds)
  && seconds >= minFetchSeconds && seconds <= maxFetchSeconds);
const valid = $derived(seconds === 0 || validPositive);
$effect(() => {
  seconds = effective;
  edited = false;
});

async function save(interval: number | null): Promise<void> {
  if (saving) return;

  error = "";
  try {
    await onsave(projectId, interval);
    seconds = effective;
    edited = false;
  } catch (error_) {
    error = String(error_);
  }
}

function saveInput(): void {
  if (saving) return;
  if (!valid || typeof seconds !== "number") {
    error = `Enter 0 or a whole number from ${ minFetchSeconds } to ${ maxFetchSeconds.toLocaleString() } seconds.`;
    return;
  }
  const pinsInheritedValue = projectId !== null && override === null && edited;
  if (seconds !== effective || pinsInheritedValue) void save(seconds);
}
</script>

<form class="mbs-5 mbe-6 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-5 gap-y-2 border-t border-divider pt-4 compact:grid-cols-1"
  novalidate onsubmit={(event) => {
    event.preventDefault();
    saveInput();
  }}>
  <div>
    <h2 class="m-0 text-[0.95rem]"><label for="git-fetch-interval">Git fetch interval</label></h2>
    <p id="git-fetch-help" class="m-0 mbs-1 text-muted">Automatically fetch remote branches for the active project. Enter 0 to disable.</p>
    <p class="m-0 text-muted" role="status">
      {#if projectId !== null}{override === null ? "Using the global setting." : "Project override."}{/if}
      {#if effective === 0}
        {projectId === null ? "Auto-fetch is off for projects using this setting." : "Auto-fetch is off for this project."}
      {/if}
    </p>
    {#if error}<p id="git-fetch-error" class="m-0 mbs-1 wrap-anywhere text-removed-ink" role="alert">{error}</p>{/if}
  </div>
  <div class="grid justify-items-start gap-1.5">
    <div class="flex flex-wrap items-center gap-[0.35rem]">
      <input id="git-fetch-interval" type="number" class="ui-input inline-20" min="0" max={maxFetchSeconds} step="1"
        bind:value={seconds} readonly={saving} required aria-invalid={!!error && !valid}
        aria-describedby={error ? "git-fetch-help git-fetch-error" : "git-fetch-help"}
        oninput={() => {
          edited = true;
          error = "";
        }} onblur={saveInput} />
      <span class="text-muted">seconds</span>
    </div>
    {#if override !== null}
      <Button disabled={saving} onclick={() => save(null)}>Use global setting</Button>
    {/if}
  </div>
</form>
