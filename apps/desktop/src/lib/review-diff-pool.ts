/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import {
  type FileDiffMetadata,
  type RenderDiffOptions,
  type ThemedDiffResult,
  DEFAULT_THEMES,
  areDiffRenderOptionsEqual,
} from "@pierre/diffs";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import {
  type ConnectRequest,
  type DiffHighlightRange,
  type DiffWorkerRequest,
  type DiffWorkerResponse,
  unpackDiffWindow,
} from "./review-diff-messages.js";

interface ViewportRender {
  owner: object;
  diff: FileDiffMetadata;
  options: RenderDiffOptions;
  range: DiffHighlightRange;
  onUpdate: (() => void) | undefined;
}

interface Viewport extends ViewportRender {
  id: number;
  key: number;
  result: ThemedDiffResult | undefined;
}

interface ReviewDiffPool extends WorkerPoolManager {
  renderDiffViewport(input: ViewportRender): ThemedDiffResult | null | undefined;
  releaseDiffViewport(owner: object): void;
  dispose(): void;
}

const windowedDiffMinLines = 4000;

function shouldHighlightViewport({ diff, options }: ViewportRender): boolean {
  const wholeFile = diff.type === "new" || diff.type === "deleted";
  const hydrated = !diff.isPartial && (diff.type === "change" || diff.type === "rename-changed");
  return (wholeFile || hydrated) && !options.useTokenTransformer
    && Math.max(diff.deletionLines.length, diff.additionLines.length) >= windowedDiffMinLines;
}

function sameExpansion(
  first: DiffHighlightRange["expandedHunks"],
  second: DiffHighlightRange["expandedHunks"],
): boolean {
  if (first === second) return true;
  if (first === true || second === true || first.size !== second.size) return false;
  return [...first].every(([index, expansion]) => {
    const other = second.get(index);
    return expansion.fromStart === other?.fromStart && expansion.fromEnd === other.fromEnd;
  });
}

function sameRange(first: DiffHighlightRange, second: DiffHighlightRange): boolean {
  return first.startingLine === second.startingLine && first.totalLines === second.totalLines
    && first.diffStyle === second.diffStyle && first.collapsedContextThreshold === second.collapsedContextThreshold
    && sameExpansion(first.expandedHunks, second.expandedHunks);
}

class ReviewDiffViewports {

  readonly #current = new Map<object, Viewport>();

  readonly #queued = new Map<object, Viewport>();

  #port: MessagePort | undefined;

  #inFlight: Viewport | undefined;

  #workerSource: number | undefined;

  #sequence = 0;

  #initializing = false;

  #ready = false;

  #failed = false;

  public connect(worker: Worker): Worker {
    this.#port?.close();
    this.#ready = false;
    this.#failed = false;
    this.#workerSource = void 0;
    const pending = this.#inFlight;
    if (pending && this.#current.get(pending.owner) === pending) this.#queued.set(pending.owner, pending);
    this.#inFlight = void 0;
    const { port1, port2 } = new MessageChannel();
    this.#port = port1;
    port1.addEventListener("message", (event: MessageEvent<DiffWorkerResponse>) => {
      if (this.#port === port1) this.#receive(event.data);
    });
    worker.addEventListener("error", () => {
      if (this.#port === port1) this.#fail();
    });
    port1.start();
    worker.postMessage({
      type: "connect-review-diff",
      port: port2,
    } satisfies ConnectRequest, [port2]);
    return worker;
  }

  public render(input: ViewportRender, pool: WorkerPoolManager): ThemedDiffResult | null | undefined {
    if (this.#failed || !shouldHighlightViewport(input)) return void 0;
    const { owner, range } = input;
    let viewport = this.#current.get(owner);
    const sameSource = viewport?.diff === input.diff && areDiffRenderOptionsEqual(viewport.options, input.options);
    if (!viewport || !sameSource || !sameRange(viewport.range, range)) {
      const id = ++this.#sequence;
      const key = sameSource && viewport ? viewport.key : id;
      if (!sameSource) this.release(owner);
      viewport = {
        ...input,
        id,
        key,
        result: void 0,
        range: {
          ...range,
          expandedHunks: range.expandedHunks === true ? true : new Map(range.expandedHunks),
        },
      };
      this.#current.set(owner, viewport);
      if (range.totalLines > 0) this.#queued.set(owner, viewport);
      else this.#queued.delete(owner);
    }
    this.#start(pool);
    viewport.result ??= pool.getPlainDiffAST(
      input.diff,
      range.startingLine,
      range.totalLines,
      range.expandedHunks,
      range.collapsedContextThreshold,
    );
    return viewport.result ?? null;
  }

  public release(owner: object): void {
    const previous = this.#current.get(owner);
    this.#current.delete(owner);
    this.#queued.delete(owner);
    if (!previous) return;
    this.#port?.postMessage({
      type: "release",
      key : previous.key,
    } satisfies DiffWorkerRequest);
    if (this.#workerSource === previous.key) this.#workerSource = void 0;
  }

  public dispose(): void {
    this.#port?.close();
    this.#port = void 0;
    this.#current.clear();
    this.#queued.clear();
    this.#inFlight = void 0;
    this.#workerSource = void 0;
    this.#ready = false;
  }

  #start(pool: WorkerPoolManager): void {
    if (pool.isInitialized()) {
      this.#ready = true;
      this.#sendNext();
    } else if (!this.#initializing && this.#queued.size > 0) {
      this.#initializing = true;
      void pool.initialize().then(
        () => {
          this.#initializing = false;
          this.#ready = pool.isInitialized();
          this.#sendNext();
        },
        () => {
          this.#initializing = false;
          this.#fail();
        },
      );
    }
  }

  #sendNext(): void {
    if (!this.#ready || !this.#port || this.#inFlight) return;
    const viewport = this.#queued.values().next().value;
    if (!viewport) return;
    const { id, owner, key, diff, options, range } = viewport;
    this.#queued.delete(owner);
    this.#inFlight = viewport;

    const request: DiffWorkerRequest = {
      type: "highlight",
      id,
      options,
      window: {
        ...range,
        key,
      },
      ...this.#workerSource !== key && { diff },
    };
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- MessagePort has a dedicated recipient.
    this.#port.postMessage(request);
    this.#workerSource = key;
  }

  #receive(message: DiffWorkerResponse): void {
    const viewport = this.#inFlight;
    if (viewport?.id !== message.id) return;
    this.#inFlight = void 0;
    const isCurrent = this.#current.get(viewport.owner) === viewport;
    if ("error" in message) {
      this.#workerSource = void 0;
      if (isCurrent) {
        this.#fail();
        return;
      }
    } else if (isCurrent) {
      viewport.result = unpackDiffWindow(message.result);
      viewport.onUpdate?.();
    }
    this.#sendNext();
  }

  #fail(): void {
    this.#failed = true;
    const updates = [...this.#current.values()];
    for (const { owner } of updates) this.release(owner);
    this.dispose();
    for (const viewport of updates) viewport.onUpdate?.();
  }

}

function createReviewDiffPool(workerFactory: () => Worker): ReviewDiffPool {
  const viewports = new ReviewDiffViewports();
  const pool = new WorkerPoolManager({
    // Successive viewports and normal Pierre requests share one highlighter.
    poolSize: 1,
    workerFactory: () => viewports.connect(workerFactory()),
  }, { theme: DEFAULT_THEMES });
  return Object.assign(pool, {
    renderDiffViewport: (input: ViewportRender): ThemedDiffResult | null | undefined => viewports.render(input, pool),
    releaseDiffViewport: (owner: object): void => viewports.release(owner),
    dispose: (): void => {
      viewports.dispose();
      pool.terminate();
    },
  });
}

export { createReviewDiffPool };
