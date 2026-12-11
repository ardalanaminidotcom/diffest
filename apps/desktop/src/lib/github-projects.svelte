<script lang="ts">
import { invoke } from "@tauri-apps/api/core";
import { onMount } from "svelte";
import {
  type GitHubAccount, type GitHubProject, type GitHubRepository, githubError, githubSessionExpired, parseGitHubPullUrl,
} from "./github.js";
import Button from "./ui/button.svelte";

interface Properties {
  account: GitHubAccount;
  active : GitHubProject | null;
  onopen(project: GitHubProject): void;
  onexpired(): void;
}

const { account, active, onopen, onexpired }: Properties = $props();

let repositories = $state.raw<GitHubRepository[]>([]);
let recentIds = $state.raw<number[]>([]);
let catalogOpen = $state(false);
let loading = $state(false);
let ready = $state(false);
let query = $state("");
let url = $state("");
let error = $state("");
let disposed = false;

const search = $derived(query.trim().toLowerCase());
const shown = $derived(repositories.filter(repository => repository.fullName.toLowerCase().includes(search)));
const recent = $derived(recentIds.flatMap((id) => {
  const repository = repositories.find(item => item.id === id);
  return repository ? [repository] : [];
}));
const missingRecent = $derived(ready && recent.length < recentIds.length);
const recentLimit = 20;
const storageKey = $derived(`diffest.github.recent.${ account.id }`);

async function loadRepositories(): Promise<void> {
  if (loading) return;

  loading = true;
  error = "";
  try {
    const list = await invoke<GitHubRepository[]>("github_repositories", { accountId: account.id });
    if (!disposed) {
      repositories = list;
      ready = true;
    }
  } catch (error_) {
    if (!disposed) {
      repositories = [];
      ready = false;
      error = githubError(error_);
      if (githubSessionExpired(error_)) onexpired();
    }
  } finally {
    if (!disposed) loading = false;
  }
}

function open(repository: GitHubRepository, number: number | null = null): void {
  recentIds = [repository.id, ...recentIds.filter(id => id !== repository.id)].slice(0, recentLimit);
  try {
    globalThis.localStorage.setItem(storageKey, JSON.stringify(recentIds));
  } catch {
    // The current session can reopen repositories while storage is unavailable.
  }
  error = "";
  catalogOpen = false;
  onopen({
    account,
    repository,
    number,
  });
}

async function openUrl(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const pull = parseGitHubPullUrl(url);
  if (!pull) {
    error = "Enter a GitHub pull request URL, such as https://github.com/owner/repo/pull/42.";
    return;
  }
  if (loading) return;

  await loadRepositories();
  if (disposed || error) return;

  const repository = repositories.find(item => item.fullName.toLowerCase() === pull.repository.toLowerCase());
  if (repository) open(repository, pull.number);
  else error = "This repository is outside your GitHub App access. Check the installation and your GitHub permissions.";
}

onMount(() => {
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(saved)) recentIds = saved.filter((id): id is number => typeof id === "number");
  } catch {
    // A missing or invalid browser store leaves the catalog available.
  }
  void loadRepositories();
  return () => {
    disposed = true;
  };
});
</script>

<section class="border-bs border-divider px-[0.65rem] py-2" aria-label="GitHub projects">
  <Button variant="text" aria-label="GitHub repositories" aria-expanded={catalogOpen}
    onclick={() => {
      catalogOpen = !catalogOpen;
      if (catalogOpen) void loadRepositories();
    }}>Browse GitHub</Button>
  {#each recent as repository (repository.id)}
    <Button variant="row" class="block w-full truncate" title={repository.fullName}
      aria-current={active?.repository.id === repository.id ? "true" : undefined}
      onclick={() => open(repository)}>{repository.fullName}</Button>
  {/each}
  {#if missingRecent}
    <p class="m-0 px-1 text-[0.85rem] text-muted" role="status">A recent repository is no longer authorized for this account.</p>
  {/if}
  {#if catalogOpen}
    <div class="mt-2 grid gap-2">
      <label class="grid gap-1 text-[0.85rem]">
        Search repositories
        <input type="search" class="ui-input min-w-0" placeholder="owner/repository" bind:value={query} />
      </label>
      {#if loading}
        <p class="m-0 text-[0.85rem] text-muted" role="status">Loading GitHub repositories…</p>
      {:else if ready && shown.length === 0}
        <p class="m-0 text-[0.85rem] text-muted">
          {query ? "No authorized repositories match. Check the GitHub App installation if a repository is missing."
            : "No authorized repositories. Install the Diffest GitHub App or ask an organization owner for access."}
        </p>
      {/if}
      {#if shown.length}
        <ul class="m-0 max-h-52 list-none overflow-auto p-0" aria-label="Authorized repositories">
          {#each shown as repository (repository.id)}
            <li>
              <Button variant="row" class="block w-full truncate" title={repository.fullName}
                onclick={() => open(repository)}>{repository.fullName}</Button>
            </li>
          {/each}
        </ul>
      {/if}
      <form class="grid gap-1" onsubmit={openUrl}>
        <label class="grid gap-1 text-[0.85rem]">
          Pull request URL
          <input class="ui-input min-w-0" required bind:value={url} />
        </label>
        <Button type="submit" disabled={loading || !url.trim()}>Open pull request</Button>
      </form>
      <Button variant="text" class="justify-self-start" disabled={loading}
        onclick={() => void loadRepositories()}>Reload repositories</Button>
    </div>
  {/if}
  {#if error}<p class="m-0 mt-1 text-[0.85rem] wrap-anywhere text-removed-ink" role="alert">{error}</p>{/if}
</section>
