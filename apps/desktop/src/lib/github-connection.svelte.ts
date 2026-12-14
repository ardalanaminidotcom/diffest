import { invoke } from "@tauri-apps/api/core";
import {
  type GitHubAccount, type GitHubDeviceCode, type GitHubDevicePoll, githubError, githubSessionExpired,
} from "./github.js";

const millisecondsPerSecond = 1000;

class GitHubConnection {

  public account = $state.raw<GitHubAccount | null>(null);

  public action = $state<"connecting" | "signingOut" | null>(null);

  public device = $state.raw<GitHubDeviceCode | null>(null);

  public error = $state("");

  public expired = $state(false);

  #operation = 0;

  #pollTimer: ReturnType<typeof globalThis.setTimeout> | undefined;

  readonly #onchange: () => void;

  public constructor(onchange: () => void) {
    this.#onchange = onchange;
  }

  #setAccount(account: GitHubAccount | null): void {
    this.account = account;
    this.expired = false;
    this.#onchange();
  }

  #showError(failure: unknown): void {
    this.error = githubError(failure);
    if (githubSessionExpired(failure)) this.expire();
  }

  public async restore(): Promise<void> {
    const operation = this.#operation;
    try {
      const saved = await invoke<GitHubAccount | null>("github_session");
      if (operation === this.#operation && saved) this.#setAccount(saved);
    } catch (error) {
      if (operation === this.#operation) this.#showError(error);
    }
  }

  async #poll(attempt: number, operation: number): Promise<void> {
    try {
      const result = await invoke<GitHubDevicePoll>("github_poll_sign_in", { attempt });
      if (operation !== this.#operation) return;

      if (result.status === "pending") {
        this.#pollTimer = globalThis.setTimeout(
          () => void this.#poll(attempt, operation),
          result.interval * millisecondsPerSecond,
        );
        return;
      }
      this.device = null;
      this.action = null;
      this.#setAccount(result.account);
    } catch (error) {
      if (operation !== this.#operation) return;

      this.device = null;
      this.action = null;
      this.#showError(error);
    }
  }

  public async connect(): Promise<void> {
    const operation = ++this.#operation;
    this.action = "connecting";
    this.error = "";
    try {
      const code = await invoke<GitHubDeviceCode>("github_begin_sign_in");
      if (operation !== this.#operation) return;

      this.device = code;
      this.#pollTimer = globalThis.setTimeout(
        () => void this.#poll(code.attempt, operation),
        code.interval * millisecondsPerSecond,
      );
    } catch (error) {
      if (operation === this.#operation) {
        this.action = null;
        this.#showError(error);
      }
    }
  }

  public async openBrowser(): Promise<void> {
    const operation = this.#operation;
    try {
      await invoke("github_open_device_page");
    } catch (error) {
      if (operation === this.#operation) this.#showError(error);
    }
  }

  public async manageInstallations(): Promise<void> {
    try {
      await invoke("github_manage_installations");
    } catch (error) {
      this.#showError(error);
    }
  }

  public async disconnect(): Promise<void> {
    const operation = ++this.#operation;
    const previous = this.account;
    this.action = "signingOut";
    this.#setAccount(null);
    this.error = "";
    try {
      await invoke("github_sign_out");
    } catch (error) {
      if (operation === this.#operation) {
        this.#setAccount(previous);
        this.#showError(error);
      }
    } finally {
      if (operation === this.#operation) this.action = null;
    }
  }

  public async cancel(): Promise<void> {
    const operation = ++this.#operation;
    globalThis.clearTimeout(this.#pollTimer);
    this.device = null;
    try {
      await invoke("github_cancel_sign_in");
      const saved = await invoke<GitHubAccount | null>("github_session");
      if (operation === this.#operation && saved?.id !== this.account?.id) this.#setAccount(saved);
    } catch (error) {
      if (operation === this.#operation) this.#showError(error);
    } finally {
      if (operation === this.#operation) this.action = null;
    }
  }

  public expire(): void {
    if (!this.action) this.#operation++;
    this.#setAccount(null);
    this.expired = true;
    this.error = "Your GitHub session expired. Connect GitHub again.";
  }

  public dispose(): void {
    this.#operation++;
    globalThis.clearTimeout(this.#pollTimer);
  }

}

export { GitHubConnection };
