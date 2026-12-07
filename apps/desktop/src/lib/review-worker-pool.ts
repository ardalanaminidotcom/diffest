import { type FileDiffMetadata, DEFAULT_THEMES, getFiletypeFromFileName, getSharedHighlighter } from "@pierre/diffs";
import { type DiffRendererInstance, type FileRendererInstance, WorkerPoolManager } from "@pierre/diffs/worker";
import DiffWorker from "@pierre/diffs/worker/worker-portable.js?worker";
import { isSupportedLanguage } from "@pierre/highlights/core";

function usesHighlights(diff: FileDiffMetadata): boolean {
  const after = diff.lang ?? getFiletypeFromFileName(diff.name);
  const before = diff.lang ?? getFiletypeFromFileName(diff.prevName ?? diff.name);
  return isSupportedLanguage(before) && isSupportedLanguage(after);
}

class ReviewWorkerPool extends WorkerPoolManager {

  #shiki: WorkerPoolManager | undefined;

  readonly #createWorker: () => Worker;

  public constructor(createWorker: () => Worker) {
    // Tauri serves worker scripts separately from the page's script policy.
    void getSharedHighlighter({
      themes              : Object.values(DEFAULT_THEMES),
      langs               : ["text"],
      preferredHighlighter: "shiki-js",
    }).catch(() => void 0);
    super({
      poolSize     : 1,
      workerFactory: createWorker,
    }, {
      theme               : DEFAULT_THEMES,
      preferredHighlighter: "highlights",
    });
    this.#createWorker = createWorker;
  }

  public override highlightDiffAST(instance: DiffRendererInstance, diff: FileDiffMetadata): void {
    if (usesHighlights(diff)) {
      super.highlightDiffAST(instance, diff);
    } else {
      this.#shiki ??= new WorkerPoolManager({
        poolSize     : 1,
        workerFactory: this.#createWorker,
      }, { theme: DEFAULT_THEMES });
      this.#shiki.highlightDiffAST(instance, diff);
    }
  }

  public override cleanUpTasks(instance: DiffRendererInstance | FileRendererInstance): void {
    this.#shiki?.cleanUpTasks(instance);
    super.cleanUpTasks(instance);
  }

  public override terminate(): void {
    this.#shiki?.terminate();
    this.#shiki = void 0;
    super.terminate();
  }

}

let pool: ReviewWorkerPool | undefined;

function getReviewWorkerPool(): WorkerPoolManager | undefined {
  if (typeof globalThis.Worker === "function") pool ??= new ReviewWorkerPool(() => new DiffWorker());
  return pool;
}

export { ReviewWorkerPool, getReviewWorkerPool };
