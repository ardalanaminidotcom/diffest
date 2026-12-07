import { invoke } from "@tauri-apps/api/core";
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

interface SavedReviewSessions {
  lastProjectId: number | null;
  sessions: Record<string, ReviewSession>;
}
/* eslint-enable @stylistic/key-spacing */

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

  readonly #sessions = new Map<number, ReviewSession>();

  readonly #scheduled = new Map<number, string>();

  #writes = Promise.resolve(null);

  public async load(): Promise<number | null> {
    const { lastProjectId, sessions } = await invoke<SavedReviewSessions>("read_review_sessions");
    for (const [project, review] of Object.entries(sessions)) {
      const id = Number(project);
      this.#sessions.set(id, review);
      this.#scheduled.set(id, JSON.stringify(review));
    }
    return lastProjectId;
  }

  public opened(projectId: number): void {
    this.#writes = this.#writes
      .then(async () => invoke<null>("remember_review_project", { projectId }))
      .catch(() => null);
  }

  public get(projectId: number): ReviewSession | null {
    return this.#sessions.get(projectId) ?? null;
  }

  public save(projectId: number, review: ReviewSession): void {
    const serialized = JSON.stringify(review);
    if (this.#scheduled.get(projectId) === serialized) return;

    const session = {
      ...review,
      range: { ...review.range },
    };
    this.#sessions.set(projectId, session);
    this.#scheduled.set(projectId, serialized);
    this.#writes = this.#writes
      .then(async () => invoke<null>("save_review_session", {
        projectId,
        session,
      }))
      .catch(() => {
        // Let the next save retry while keeping the current session in memory.
        if (this.#scheduled.get(projectId) === serialized) this.#scheduled.delete(projectId);
        return null;
      });
  }

  public async flush(): Promise<void> {
    await this.#writes;
  }

}

export type { ReviewSession };
