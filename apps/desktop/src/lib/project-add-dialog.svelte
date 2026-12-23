<script lang="ts">
import type { Project, Registration } from "./revisions.js";
import { invoke } from "@tauri-apps/api/core";
import { onMount, untrack } from "svelte";
import {
  type GitHubAccount, type GitHubRepository, githubError, githubPublicRepositoryMissing, githubSessionExpired,
  parseGitHubPullUrl, parseGitHubRepositoryUrl,
} from "./github.js";
import Button from "./ui/button.svelte";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  mode: "github" | "clone";
  account: GitHubAccount | null;
  checkoutLabel(path: string): string;
  checkoutForRepository(name: string): Project | undefined;
  projectForRepository(repository: GitHubRepository): Project | undefined;
  onadd(account: GitHubAccount | null, repository: GitHubRepository, number: number | null): Promise<void>;
  onclone(registration: Registration): void;
  onclose(): void;
  onsettings(): void;
  onexpired(): void;
}
/* eslint-enable @stylistic/key-spacing */

const {
  mode, account, checkoutLabel, checkoutForRepository, projectForRepository, onadd, onclone,
  onclose, onsettings, onexpired,
}: Properties = $props();
let dialog: HTMLDialogElement;
let repositories = $state.raw<GitHubRepository[]>([]);
let loading = $state(false);
let pending = $state(false);
let error = $state("");
let offerPrivateAccess = $state(false);
let disposed = false;
let query = $state("");
let selectedId = $state<number | null>(null);
const pull = $derived(parseGitHubPullUrl(query));
const pasted = $derived(pull?.repository ?? parseGitHubRepositoryUrl(query));
const publicName = $derived(pasted ?? (/^[\w.-]+\/[\w.-]+$/u.test(query.trim()) ? query.trim() : null));
const search = $derived((pasted ?? query.trim()).toLowerCase());
const matches = $derived(repositories.filter(({ fullName }) => {
  const name = fullName.toLowerCase();
  return pasted ? name === search : name.includes(search);
}));
const selected = $derived(pasted ? matches[0] : matches.find(repository => repository.id === selectedId));
const canAdd = $derived(Boolean(selected || publicName));
const existingSelection = $derived(selected
  ? projectForRepository(selected)
  : publicName && checkoutForRepository(publicName));

let source = $state("");
let parent = $state("");
let choosingFolder = $state(false);
const name = $derived.by(() => {
  const value = source.trim()
    .replace(/[?#].*$/u, "")
    .replace(/\/+$/u, "");
  const tail = value.split("/").at(-1) ?? "";
  return (tail.split(":").at(-1) ?? "").replace(/\.git$/u, "");
});
const separator = $derived(parent.includes("\\") ? "\\" : "/");
const destination = $derived(`${ parent.replace(/[\\/]+$/u, "") }${ separator }${ name }`);

onMount(() => {
  dialog.showModal();
  return () => {
    disposed = true;
  };
});

async function loadRepositories(current: GitHubAccount): Promise<void> {
  repositories = [];
  error = "";
  offerPrivateAccess = false;
  loading = true;
  try {
    const list = await invoke<GitHubRepository[]>("github_repositories", { accountId: current.id });
    if (!disposed && account === current) repositories = list;
  } catch (error_) {
    if (disposed || account !== current) return;
    error = githubError(error_);
    if (githubSessionExpired(error_)) onexpired();
  } finally {
    if (!disposed && account === current) loading = false;
  }
}

$effect(() => {
  const current = account;
  repositories = [];
  selectedId = null;
  query = "";
  if (mode === "github" && current) untrack(() => void loadRepositories(current));
  else loading = false;
});

async function addRepository(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const current = account;
  if (loading || pending || !canAdd) return;

  pending = true;
  error = "";
  offerPrivateAccess = false;
  try {
    const number = pull?.number ?? null;
    const repository = selected ?? await invoke<GitHubRepository>("github_repository", {
      fullName : publicName,
      accountId: current?.id ?? null,
    });
    if (disposed || account !== current) return;
    await onadd(current, repository, number);
    if (!disposed && account === current) onclose();
  } catch (error_) {
    if (disposed || account !== current) return;
    error = githubError(error_);
    offerPrivateAccess = !current?.privateRepositories && githubPublicRepositoryMissing(error_);
    if (githubSessionExpired(error_)) onexpired();
  } finally {
    pending = false;
  }
}

async function chooseFolder(): Promise<void> {
  choosingFolder = true;
  error = "";
  try {
    const selectedFolder = await invoke<string | null>("pick_clone_destination");
    if (selectedFolder) parent = selectedFolder;
  } catch (error_) {
    error = String(error_);
  } finally {
    choosingFolder = false;
  }
}

async function clone(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  if (pending || choosingFolder || !name || !parent) return;

  pending = true;
  error = "";
  try {
    const registration = await invoke<Registration>("clone_project", {
      source: source.trim(),
      parent,
      name,
    });
    onclose();
    onclone(registration);
  } catch (error_) {
    error = String(error_);
  } finally {
    pending = false;
  }
}
</script>

<dialog bind:this={dialog} aria-labelledby="add-project-title" aria-busy={pending || loading} onclose={onclose}
  oncancel={event => { if (pending || choosingFolder) event.preventDefault(); }}
  class={["m-auto box-border max-w-[calc(100%-2rem)] rounded-2xl border border-divider bg-surface p-6 text-foreground backdrop:bg-black/25 backdrop:backdrop-blur-sm",
    mode === "github" ? "w-[398px]" : "w-[27rem]"]}>
  <h2 id="add-project-title" class="m-0 mb-4 text-[1.3rem]">{mode === "github" ? "Add a GitHub repository" : "Clone a Git repository"}</h2>
  {#if mode === "github"}
      <form id="add-project-form" class="grid grid-cols-1 gap-[10px]" onsubmit={event => void addRepository(event)}>
        <label class="grid gap-1">Search repositories or paste a GitHub URL
          <input class="ui-input w-full" type="search" placeholder="owner/repository" disabled={pending}
            bind:value={query} oninput={() => { selectedId = null; error = ""; }} />
        </label>
        {#if account}
          {@const current = account}
          <div class="mt-[2px] flex flex-wrap items-center justify-between gap-1">
            <strong class="text-[12px]">Authorized repositories</strong>
            <Button variant="text" disabled={loading || pending} onclick={() => void loadRepositories(current)}>Reload repositories</Button>
          </div>
        {/if}
        {#if loading}
          <p class="m-0 text-muted" role="status">Loading GitHub repositories…</p>
        {:else if matches.length}
          <ul class="m-0 grid max-h-52 list-none gap-0.5 overflow-auto p-0" aria-label="Authorized repositories">
            {#each matches as repository (repository.id)}
              {@const existing = projectForRepository(repository)}
              {@const checkout = existing?.mainCheckout ?? existing?.worktrees[0]?.path}
              <li>
                <label class={[
                  "ui-button ui-button-row block w-full truncate focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-accent",
                  selected?.id === repository.id ? "border-selection-border bg-selection text-accent" : "hover:bg-hover",
                  pending ? "opacity-60" : "cursor-pointer",
                ]} title={repository.fullName}>
                  <input type="radio" class="sr-only" name="github-repository" value={repository.id} checked={selected?.id === repository.id}
                    disabled={pending} onchange={() => { selectedId = repository.id; error = ""; }} />
                  {repository.fullName}
                  {#if existing}
                    <small class="block truncate text-muted">Already added · {checkout ? checkoutLabel(checkout) : "GitHub"}</small>
                  {/if}
                </label>
              </li>
            {/each}
          </ul>
        {:else if !error && !publicName}
          <p class="m-0 text-muted" role="status">
            {account ? "No authorized repositories match." : "Enter a public repository name or paste a GitHub URL."}
          </p>
        {/if}
        {#if pull}
          <p class="m-0 text-muted">Open pull request #{pull.number}{existingSelection ? " in the existing project" : " after adding this repository"}.</p>
        {/if}
      </form>
  {:else}
    <form id="add-project-form" class="grid gap-2" onsubmit={event => void clone(event)}>
      <label class="grid gap-1">Git URL
        <input class="ui-input w-full" type="text" required placeholder="https://github.com/owner/repository.git"
          disabled={pending} bind:value={source} />
      </label>
      <div class="grid gap-1">
        <span id="clone-destination">Destination folder</span>
        <div class="flex gap-2">
          <input class="ui-input min-w-0 flex-1" aria-labelledby="clone-destination" value={parent ? checkoutLabel(parent) : ""} readonly />
          <Button disabled={pending || choosingFolder} onclick={() => void chooseFolder()}>Choose folder…</Button>
        </div>
      </div>
      {#if parent && name}
        <p class="m-0 text-muted">New checkout <code class="block wrap-anywhere">{checkoutLabel(destination)}</code></p>
      {/if}
    </form>
  {/if}
  {#if error}<p class="m-0 mt-2 wrap-anywhere text-removed-ink" role="alert">{error}</p>{/if}
  <footer class="mt-[12px] flex flex-wrap justify-end gap-[8px] border-bs border-divider pt-[12px]">
    {#if mode === "github" && (!account || (error && offerPrivateAccess))}
      <Button variant="text" class="me-auto" disabled={pending} onclick={onsettings}>Open GitHub Settings</Button>
    {/if}
    <Button disabled={pending || choosingFolder} onclick={onclose}>Cancel</Button>
    {#if mode === "clone"}
      <Button type="submit" form="add-project-form" variant="primary" disabled={pending || choosingFolder || !parent || !name}>
        {pending ? "Cloning…" : "Clone and add"}
      </Button>
    {:else}
      <Button type="submit" form="add-project-form" variant="primary" disabled={pending || loading || !canAdd}>
        {#if existingSelection}
          {pending ? "Opening…" : pull ? "Open PR in existing project" : "Open existing project"}
        {:else}
          {pending ? "Adding…" : pull ? "Add and open pull request" : "Add repository"}
        {/if}
      </Button>
    {/if}
  </footer>
</dialog>
