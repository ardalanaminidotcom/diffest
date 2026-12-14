import type { GitHubProject, GitHubReview, GitHubRevision } from "./github.js";
import type { DiffLayout } from "./revisions.js";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface ReviewPosition {
  number: number;
  revision: GitHubRevision;
}

interface CheckoutPulls {
  fullName: string;
  active: boolean;
}

/* eslint-enable @stylistic/key-spacing */

const reviewKeyPrefix = "diffest.github.review.v1/";
const snapshotSuffix = "/diff";

// Leave space for viewed marks and review positions independently of patch size.
const snapshotBudget = 1_000_000;

function read<T>(key: string, valid: (value: unknown) => value is T): T | null {
  try {
    const value = globalThis.localStorage.getItem(key);
    const parsed: unknown = value === null ? null : JSON.parse(value);
    return valid(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function save(key: string, value: unknown): void {
  try {
    globalThis.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The review can still be used when device storage is full or unavailable.
  }
}

function sessionKey(project: GitHubProject): string {
  const actor = project.repository.installationId === null ? "public" : project.account?.id;
  return `${ reviewKeyPrefix }${ project.projectId }/${ project.repository.id }/${ actor }`;
}

function isRevision(value: unknown): value is GitHubRevision {
  return typeof value === "object" && value !== null
    && "base" in value && typeof value.base === "string"
    && "head" in value && typeof value.head === "string";
}

function isPosition(value: unknown): value is ReviewPosition {
  return typeof value === "object" && value !== null
    && "number" in value && typeof value.number === "number"
    && "revision" in value && isRevision(value.revision);
}

function isSnapshot(value: unknown): value is GitHubReview {
  return isPosition(value)
    && "id" in value && typeof value.id === "string"
    && "title" in value && typeof value.title === "string"
    && "files" in value && Array.isArray(value.files);
}

function isLayout(value: unknown): value is DiffLayout {
  return value === "unified" || value === "split";
}

function isCheckoutPulls(value: unknown): value is CheckoutPulls {
  return typeof value === "object" && value !== null
    && "fullName" in value && typeof value.fullName === "string"
    && "active" in value && typeof value.active === "boolean";
}

function savedPull(project: GitHubProject): ReviewPosition | null {
  return read(sessionKey(project), isPosition);
}

function savedSnapshot(project: GitHubProject): GitHubReview | null {
  return read(`${ sessionKey(project) }${ snapshotSuffix }`, isSnapshot);
}

function savePull(project: GitHubProject, review: GitHubReview): void {
  const key = sessionKey(project);
  save(key, {
    number  : review.number,
    revision: review.revision,
  });
  try {
    const storage = globalThis.localStorage;
    const snapshotKey = `${ key }${ snapshotSuffix }`;
    const snapshot = JSON.stringify({
      ...review,
      sessionExpired: false,
      viewed        : null,
    });
    if (snapshot.length > snapshotBudget) {
      storage.removeItem(snapshotKey);
      return;
    }

    let remaining = snapshotBudget - snapshot.length;
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const other of keys) {
      if (!other || other === snapshotKey) continue;
      if (!other.startsWith(reviewKeyPrefix) || !other.endsWith(snapshotSuffix)) continue;

      const size = storage.getItem(other)?.length ?? 0;
      if (size > remaining) storage.removeItem(other);
      else remaining -= size;
    }
    storage.setItem(snapshotKey, snapshot);
  } catch {
    // A saved revision can still be shown when GitHub returns the same commit pair.
  }
}

function savedPullLayout(project: GitHubProject): DiffLayout | null {
  return read(`${ sessionKey(project) }/layout`, isLayout);
}

function savePullLayout(project: GitHubProject, layout: DiffLayout): void {
  save(`${ sessionKey(project) }/layout`, layout);
}

function savedCheckoutPulls(projectId: number): CheckoutPulls | null {
  return read(`diffest.github.checkout.v1/${ projectId }`, isCheckoutPulls);
}

function saveCheckoutPulls(projectId: number, choice: CheckoutPulls): void {
  save(`diffest.github.checkout.v1/${ projectId }`, choice);
}

export {
  saveCheckoutPulls, savePull, savePullLayout, savedCheckoutPulls, savedPull, savedPullLayout, savedSnapshot,
};
