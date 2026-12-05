const millisecondsPerSecond = 1000;
const maxTimerDelay = 2_147_483_647;

/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
export interface GitFetchSettings {
  globalSeconds: number;
  projectSeconds: Record<number, number>;
}
/* eslint-enable @stylistic/key-spacing */

export const minFetchSeconds = 30;
export const maxFetchSeconds = 4_294_967_295;

export function fetchInterval(settings: GitFetchSettings | undefined, project: number): number {
  return settings?.projectSeconds[project] ?? settings?.globalSeconds ?? 0;
}

export class ProjectFetches<Result> {

  readonly #pending = new Map<number, Promise<Result>>();

  readonly #fetchedAt = new Map<number, number>();

  readonly #fetch: (checkout: string, background: boolean) => Promise<Result>;

  public constructor(fetch: (checkout: string, background: boolean) => Promise<Result>) {
    this.#fetch = fetch;
  }

  public pending(project: number): Promise<Result> | undefined {
    return this.#pending.get(project);
  }

  public onOpen(project: number, checkout: string, seconds: number): Promise<Result> | null {
    if (seconds === 0) return null;

    const pending = this.pending(project);
    if (pending) return pending;

    const lastFetch = this.#fetchedAt.get(project);
    if (typeof lastFetch === "number" && Date.now() - lastFetch < seconds * millisecondsPerSecond) return null;

    return this.start(project, checkout, true);
  }

  public async start(project: number, checkout: string, background: boolean): Promise<Result> {
    const pending = this.pending(project);
    if (pending) return pending;

    const request = this.#fetch(checkout, background).then((result) => {
      this.#fetchedAt.set(project, Date.now());
      return result;
    })
      .finally(() => {
        this.#pending.delete(project);
      });
    this.#pending.set(project, request);
    return request;
  }

}

export function scheduleProjectFetch(seconds: number, onTick: () => void, start = Date.now()): () => void {
  const interval = seconds * millisecondsPerSecond;
  let timer: ReturnType<typeof globalThis.setTimeout>;
  function nextTick(now: number): number {
    const ticks = Math.floor((now - start) / interval) + 1;
    const delay = ticks * interval;
    return start + delay;
  }
  let due = nextTick(Date.now());

  function schedule(): void {
    // JavaScript timers accept delays up to a signed 32-bit integer.
    timer = globalThis.setTimeout(() => {
      const now = Date.now();
      if (now >= due) {
        due = nextTick(now);
        onTick();
      }
      schedule();
    }, Math.min(due - Date.now(), maxTimerDelay));
  }
  schedule();
  return () => globalThis.clearTimeout(timer);
}
