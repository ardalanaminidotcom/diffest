/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { ChangedFile } from "./revisions.js";

interface GitHubAccount {
  id: number;
  login: string;
}

interface GitHubRepository {
  id: number;
  installationId: number | null;
  fullName: string;
  public?: boolean;
}

interface GitHubProject {
  projectId: number;
  account: GitHubAccount | null;
  repository: GitHubRepository;
  number: number | null;
}

interface GitHubPull {
  number: number;
  title: string;
  draft: boolean;
}

interface GitHubPullCatalog {
  pulls: GitHubPull[];
  requested: number[] | null;
}

interface GitHubRevision {
  base: string;
  head: string;
}

interface GitHubViewedState {
  revision: GitHubRevision;
  viewed: string[] | null;
  sessionExpired?: boolean;
  revisionChecked?: boolean;
}

interface GitHubFile extends ChangedFile {
  additions: number;
  deletions: number;
}

interface GitHubReview extends GitHubViewedState, GitHubPull {
  id: string;
  description: string | null;
  author: string;
  baseBranch: string;
  headBranch: string;
  state: "open" | "closed" | "merged";
  files: GitHubFile[];
  changedFiles: number;
  additions?: number;
  deletions?: number;
}

interface GitHubDeviceCode {
  attempt: number;
  userCode: string;
  interval: number;
}

type GitHubDevicePoll
  = | {
    status: "pending";
    interval: number;
  }
  | {
    status: "connected";
    account: GitHubAccount;
  };

function sameGitHubRevision(left: GitHubRevision, right: GitHubRevision): boolean {
  return left.base === right.base && left.head === right.head;
}

function githubError(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) return String(error.message);
  return String(error);
}

function githubSessionExpired(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "kind" in error && error.kind === "session_expired");
}

function githubRepositoryAccessDenied(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "kind" in error && error.kind === "repository_access");
}

function githubViewedUnavailable(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "kind" in error && error.kind === "viewed_unavailable");
}

function githubPublicRepositoryMissing(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "kind" in error && error.kind === "public_repository_missing");
}

const maxPullNumber = 2_147_483_647;

function parseGitHubPullUrl(input: string): {
  repository: string;
  number: number;
} | null {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)(?:[/?#].*)?$/iu.exec(input.trim());
  if (!match) return null;
  const [, repository, id] = match;
  if (!repository || !id) return null;

  const number = Number(id);
  return number <= maxPullNumber
    ? {
        repository,
        number,
      }
    : null;
}

function parseGitHubRepositoryUrl(input: string): string | null {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/?(?:[?#].*)?$/iu.exec(input.trim());
  return match?.[1]?.replace(/\.git$/iu, "") ?? null;
}

export {
  githubError, githubPublicRepositoryMissing, githubRepositoryAccessDenied, githubSessionExpired,
  githubViewedUnavailable, parseGitHubPullUrl, parseGitHubRepositoryUrl, sameGitHubRevision,
};
export type {
  GitHubAccount, GitHubDeviceCode, GitHubDevicePoll, GitHubProject, GitHubPull, GitHubPullCatalog,
  GitHubRepository, GitHubReview, GitHubRevision, GitHubViewedState,
};
