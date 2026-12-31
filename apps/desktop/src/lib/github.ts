/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { ChangedFile } from "./revisions.js";

interface GitHubAccount {
  id: number;
  login: string;
  privateRepositories: boolean;
}

interface GitHubRepository {
  id: number;
  fullName: string;
  public: boolean;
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
  nextPage: number | null;
  nextRequestedPage: number | null;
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
  unavailable?: boolean;
}

interface GitHubPullOverview extends GitHubPull {
  description: string | null;
  descriptionHtml?: string | null;
  author: string;
  authorAvatarUrl?: string | null;
  baseBranch: string;
  headBranch: string;
  state: "open" | "closed" | "merged";
  changedFiles: number;
  additions?: number;
  deletions?: number;
}

interface GitHubReview extends GitHubViewedState, GitHubPullOverview {
  id: string;
  files: GitHubFile[];
  comparisonDeferred?: boolean;
  pageResource?: number;
  mergeBase?: string | null;
  headRepository?: GitHubRepository | null;
}

interface GitHubPullUpdate extends GitHubViewedState {
  overview: GitHubPullOverview | null;
  syncError?: {
    kind: string;
    message: string;
  } | null;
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

function githubOrganizationApprovalRequired(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "kind" in error
    && error.kind === "organization_approval_required");
}

function githubPrivateAccessRequired(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "kind" in error && error.kind === "private_access_required");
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
  githubError, githubOrganizationApprovalRequired, githubPrivateAccessRequired, githubPublicRepositoryMissing,
  githubRepositoryAccessDenied, githubSessionExpired,
  githubViewedUnavailable, parseGitHubPullUrl, parseGitHubRepositoryUrl, sameGitHubRevision,
};
export type {
  GitHubAccount, GitHubDeviceCode, GitHubDevicePoll, GitHubProject, GitHubPull, GitHubPullCatalog,
  GitHubPullOverview, GitHubPullUpdate, GitHubRepository, GitHubReview, GitHubRevision, GitHubViewedState,
};
