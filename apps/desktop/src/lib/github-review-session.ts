import type { GitHubProject, GitHubReview, GitHubRevision } from "./github.js";
import type { DiffLayout, PatchPage } from "./revisions.js";
import { invoke } from "@tauri-apps/api/core";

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
  const actor = project.repository.public ? "public" : project.account?.id;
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

function isFile(value: unknown): boolean {
  return typeof value === "object" && value !== null
    && "path" in value && typeof value.path === "string"
    && "patch" in value && typeof value.patch === "string"
    && "status" in value && typeof value.status === "string"
    && "additions" in value && typeof value.additions === "number"
    && "deletions" in value && typeof value.deletions === "number";
}

function isSnapshot(value: unknown): value is GitHubReview {
  return isPosition(value)
    && "id" in value && typeof value.id === "string"
    && "title" in value && typeof value.title === "string"
    && "files" in value && Array.isArray(value.files) && value.files.every(isFile);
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

async function savePull(project: GitHubProject, review: GitHubReview, current: () => boolean): Promise<void> {
  const key = sessionKey(project);
  save(key, {
    number  : review.number,
    revision: review.revision,
  });
  try {
    const storage = globalThis.localStorage;
    const snapshotKey = `${ key }${ snapshotSuffix }`;

    // The resource belongs to this webview. Save self-contained pages only
    // when the original patch fits the existing offline snapshot budget.
    const { pageResource, ...data } = review;
    if (pageResource != null) {
      const pages = await invoke<Partial<Record<string, PatchPage[]>> | null>("github_snapshot_pages", {
        resource: pageResource,
      });
      if (!current()) return;
      if (!pages) {
        storage.removeItem(snapshotKey);
        return;
      }
      data.files = review.files.map((file) => {
        if (!file.pages) return file;
        const saved = pages[file.pages.key];
        if (saved?.length !== file.pages.rows.length) throw new Error("Incomplete pull request snapshot");
        const copy = {
          ...file.pages,
          saved,
        };
        delete copy.resource;
        return {
          ...file,
          pages: copy,
        };
      });
    }
    const snapshot = JSON.stringify({
      ...data,
      descriptionHtml: null,
      sessionExpired : false,
      viewed         : null,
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

function removeSnapshots(matches: (project: string, actor: string) => boolean): void {
  try {
    const storage = globalThis.localStorage;
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) {
      if (!key?.startsWith(reviewKeyPrefix) || !key.endsWith(snapshotSuffix)) continue;
      const [project, , actor] = key.slice(reviewKeyPrefix.length).split("/");
      if (project && actor && matches(project, actor)) storage.removeItem(key);
    }
  } catch {
    // Access to saved reviews is still scoped to the current account.
  }
}

function removeOtherAccountSnapshots(accountId: number | null): void {
  removeSnapshots((_, actor) => actor !== "public" && actor !== String(accountId));
}

function removeProjectSnapshots(projectId: number): void {
  removeSnapshots(project => project === String(projectId));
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
  removeOtherAccountSnapshots, removeProjectSnapshots, saveCheckoutPulls, savePull, savePullLayout,
  savedCheckoutPulls, savedPull, savedPullLayout, savedSnapshot,
};
