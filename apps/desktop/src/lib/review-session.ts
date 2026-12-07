import {
  type DiffLayout, type ReviewSelection, type ReviewTab, type Revisions, rangeBranchChoices,
} from "./revisions.js";

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface ReviewSession {
  checkout: string;
  tab: ReviewTab;
  commit: string;
  range: ReviewSelection;
  layout: DiffLayout | null;
  file: string | null;
  offset: number;
  collapsed: boolean | null;
}
/* eslint-enable @stylistic/key-spacing */

const lastProjectKey = "diffest.last-project";

function sessionKey(projectId: number): string {
  return `diffest.review-session.v1.${ projectId }`;
}

function read(key: string): string | null {
  try {
    return globalThis.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    globalThis.localStorage.setItem(key, value);
  } catch {
    // Keep the current review usable when the webview cannot persist state.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function availableReviewRange(selection: ReviewSelection, revisions: Revisions): ReviewSelection {
  const available = new Set(rangeBranchChoices(revisions).flatMap(group => group.choices.map(({ value }) => value)));
  const base = available.has(selection.base) ? selection.base : "";
  const target = available.has(selection.target) ? selection.target : "";
  if (base === selection.base && target === selection.target) return selection;

  return {
    ...selection,
    base,
    target,
  };
}

export class ReviewSessions {

  readonly #sessions = new Map<number, string>();

  public static get lastProjectId(): number | null {
    const id = Number(read(lastProjectKey));
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  public static opened(projectId: number): void {
    write(lastProjectKey, String(projectId));
  }

  public get(projectId: number): ReviewSession | null {
    const serialized = this.#sessions.get(projectId) ?? read(sessionKey(projectId));
    if (!serialized) return null;

    try {
      const saved: unknown = JSON.parse(serialized);
      if (!isRecord(saved) || !isRecord(saved.range)) return null;

      const { checkout, tab, commit, range: { base, target, mode }, layout, file, offset, collapsed } = saved;
      if (typeof checkout !== "string" || typeof commit !== "string") return null;
      if (tab !== "worktree" && tab !== "commit" && tab !== "range") return null;
      if (layout !== null && layout !== "unified" && layout !== "split") return null;
      if (typeof base !== "string" || typeof target !== "string") return null;
      if (mode !== "between" && mode !== "divergence") return null;
      if (file !== null && typeof file !== "string") return null;
      if (typeof offset !== "number" || !Number.isFinite(offset)) return null;

      return {
        checkout,
        tab,
        commit,
        range: {
          base,
          target,
          mode,
        },
        layout,
        file,
        offset,
        collapsed: typeof collapsed === "boolean" ? collapsed : null,
      };
    } catch {
      return null;
    }
  }

  public save(projectId: number, review: ReviewSession): void {
    const serialized = JSON.stringify(review);
    if (this.#sessions.get(projectId) === serialized) return;

    this.#sessions.set(projectId, serialized);
    write(sessionKey(projectId), serialized);
  }

}
