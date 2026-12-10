<script lang="ts">
import { invoke } from "@tauri-apps/api/core";
import { onMount } from "svelte";
import {
  type GitHubAccount, type GitHubDeviceCode, type GitHubDevicePoll, type GitHubProject, type GitHubRepository,
  githubError, githubSessionExpired, parseGitHubPullUrl,
} from "./github.js";
import Button from "./ui/button.svelte";

interface Properties {
  active: GitHubProject | null;
  onopen(project: GitHubProject): void;
  onaccount(account: GitHubAccount | null): void;
}

const { active, onopen, onaccount }: Properties = $props();

let account = $state.raw<GitHubAccount | null>(null);
let repositories = $state.raw<GitHubRepository[]>([]);
let recentIds = $state.raw<number[]>([]);
let catalogOpen = $state(false);
let loading = $state(false);
let ready = $state(false);
let accountAction = $state<"connecting" | "signingOut" | null>(null);
let device = $state.raw<GitHubDeviceCode | null>(null);
let query = $state("");
let url = $state("");
let error = $state("");
let scope = 0;
let pollTimer: ReturnType<typeof globalThis.setTimeout> | undefined;

const search = $derived(query.trim().toLowerCase());
const shown = $derived(repositories.filter(repository => repository.fullName.toLowerCase().includes(search)));
const recent = $derived(recentIds.flatMap((id) => {
  const repository = repositories.find(item => item.id === id);
  return repository ? [repository] : [];
}));
const missingRecent = $derived(ready && recent.length < recentIds.length);
const recentLimit = 20;
const millisecondsPerSecond = 1000;

function storageKey(id: number): string {
  return `diffest.github.recent.${ id }`;
}

function setAccount(next: GitHubAccount | null): void {
  account = next;
  onaccount(next);
  repositories = [];
  ready = false;
  loading = false;
  recentIds = [];
  query = "";
  url = "";
  if (!next) return;

  try {
    const saved: unknown = JSON.parse(globalThis.localStorage.getItem(storageKey(next.id)) ?? "[]");
    if (Array.isArray(saved)) recentIds = saved.filter((id): id is number => typeof id === "number");
  } catch {
    // A missing or invalid browser store leaves the catalog available.
  }
}

function showError(failure: unknown): void {
  error = githubError(failure);
  if (githubSessionExpired(failure)) setAccount(null);
}

async function loadRepositories(current: GitHubAccount): Promise<void> {
  if (loading) return;

  const operation = scope;
  loading = true;
  error = "";
  try {
    const list = await invoke<GitHubRepository[]>("github_repositories", { accountId: current.id });
    if (scope === operation) {
      repositories = list;
      ready = true;
    }
  } catch (error_) {
    if (scope === operation) {
      repositories = [];
      ready = false;
      showError(error_);
    }
  } finally {
    if (scope === operation) loading = false;
  }
}

async function restoreAccount(): Promise<void> {
  const operation = scope;
  try {
    const saved = await invoke<GitHubAccount | null>("github_session");
    if (scope === operation && saved) {
      setAccount(saved);
      void loadRepositories(saved);
    }
  } catch (error_) {
    if (scope === operation) showError(error_);
  }
}

async function poll(attempt: number, operation: number): Promise<void> {
  try {
    const result = await invoke<GitHubDevicePoll>("github_poll_sign_in", { attempt });
    if (scope !== operation) return;

    if (result.status === "pending") {
      pollTimer = globalThis.setTimeout(() => void poll(attempt, operation), result.interval * millisecondsPerSecond);
      return;
    }
    device = null;
    accountAction = null;
    catalogOpen = true;
    setAccount(result.account);
    void loadRepositories(result.account);
  } catch (error_) {
    if (scope !== operation) return;

    device = null;
    accountAction = null;
    showError(error_);
    if (account && !ready) void loadRepositories(account);
  }
}

async function connect(): Promise<void> {
  const operation = ++scope;
  accountAction = "connecting";
  loading = false;
  error = "";
  try {
    const code = await invoke<GitHubDeviceCode>("github_begin_sign_in");
    if (scope !== operation) return;

    device = code;
    pollTimer = globalThis.setTimeout(() => void poll(code.attempt, operation), code.interval * millisecondsPerSecond);
  } catch (error_) {
    if (scope === operation) {
      accountAction = null;
      showError(error_);
    }
  }
}

async function disconnect(): Promise<void> {
  const operation = ++scope;
  const previous = account;
  globalThis.clearTimeout(pollTimer);
  device = null;
  accountAction = "signingOut";
  setAccount(null);
  error = "";
  try {
    await invoke("github_sign_out");
  } catch (error_) {
    if (scope === operation) {
      setAccount(previous);
      if (previous) void loadRepositories(previous);
      showError(error_);
    }
  } finally {
    if (scope === operation) accountAction = null;
  }
}

async function cancel(): Promise<void> {
  const operation = ++scope;
  globalThis.clearTimeout(pollTimer);
  device = null;
  try {
    await invoke("github_cancel_sign_in");
    const saved = await invoke<GitHubAccount | null>("github_session");
    if (scope !== operation) return;

    if (saved?.id !== account?.id) setAccount(saved);
    if (account && !ready) void loadRepositories(account);
  } catch (error_) {
    if (scope === operation) showError(error_);
  } finally {
    if (scope === operation) accountAction = null;
  }
}

function open(repository: GitHubRepository, number: number | null = null): void {
  if (!account) return;

  recentIds = [repository.id, ...recentIds.filter(id => id !== repository.id)].slice(0, recentLimit);
  try {
    globalThis.localStorage.setItem(storageKey(account.id), JSON.stringify(recentIds));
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
  const current = account;
  if (!current || loading) return;

  const operation = scope;
  await loadRepositories(current);
  if (scope !== operation || account !== current || error) return;

  const repository = repositories.find(item => item.fullName.toLowerCase() === pull.repository.toLowerCase());
  if (repository) open(repository, pull.number);
  else error = "This repository is outside your GitHub App access. Check the installation and your GitHub permissions.";
}

function sessionExpired(): void {
  if (!accountAction) scope++;
  setAccount(null);
  error = "Your GitHub session expired. Connect GitHub again.";
}

onMount(() => {
  void restoreAccount();
  return () => {
    scope++;
    globalThis.clearTimeout(pollTimer);
  };
});
export { sessionExpired };
</script>

<section class="border-bs border-divider px-[0.65rem] py-2" aria-label="GitHub projects">
  {#if device}
    <p class="m-0 text-[0.85rem] text-muted">Enter this code in your browser and authorize Diffest as the account you want to use.</p>
    <p class="my-2 font-mono font-semibold" aria-label="GitHub device code">{device.userCode}</p>
    <div class="flex flex-wrap gap-1">
      <Button onclick={() => void invoke("github_open_device_page").catch(showError)}>Open browser</Button>
      <Button variant="text" onclick={() => void cancel()}>Cancel</Button>
    </div>
  {:else if accountAction}
    <p class="m-0 text-[0.85rem] text-muted" role="status">
      {accountAction === "signingOut" ? "Signing out…" : "Connecting to GitHub…"}
    </p>
  {:else if account}
    <div class="flex min-w-0 flex-wrap items-center gap-1">
      <strong class="min-w-0 flex-1 truncate" title={`GitHub · @${ account.login }`}>@{account.login}</strong>
      <Button variant="text" aria-label="GitHub repositories" aria-expanded={catalogOpen}
        onclick={() => {
          catalogOpen = !catalogOpen;
          if (catalogOpen && account) void loadRepositories(account);
        }}>Browse GitHub</Button>
    </div>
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
        <div class="flex flex-wrap gap-1">
          <Button variant="text" disabled={loading} onclick={() => { if (account) void loadRepositories(account); }}>Reload repositories</Button>
          <Button variant="text" onclick={() => void connect()}>Switch account</Button>
          <Button variant="text" onclick={() => void disconnect()}>Sign out</Button>
        </div>
      </div>
    {/if}
  {:else}
    <Button variant="quiet" onclick={() => void connect()}>Connect GitHub</Button>
  {/if}
  {#if error}<p class="m-0 mt-1 text-[0.85rem] wrap-anywhere text-removed-ink" role="alert">{error}</p>{/if}
</section>
