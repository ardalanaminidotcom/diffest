import { type DiffsHighlighter, type FileDiffMetadata, getFiletypeFromFileName } from "@pierre/diffs";
import { registerDiffWorker } from "@pierre/diffs/worker/extension";
import { ReviewDiffHighlighter } from "./review-diff-highlight.js";
import {
  type ConnectRequest,
  type DiffWorkerRequest,
  type DiffWorkerResponse,
  type HighlightRequest,
  packDiffWindow,
} from "./review-diff-messages.js";

interface DiffSource {
  cacheKey: number;
  fileDiff: FileDiffMetadata;
}

async function loadFileLanguages(diff: FileDiffMetadata, highlighter: DiffsHighlighter): Promise<void> {
  const languages = diff.lang === void 0
    ? [
        getFiletypeFromFileName(diff.prevName ?? diff.name),
        getFiletypeFromFileName(diff.name),
      ]
    : [diff.lang];
  const missing = [...new Set(languages)].filter(language => !highlighter.hasLoadedLanguages([language]));
  if (missing.length > 0) await highlighter.loadLanguages(missing);
}

registerDiffWorker((event: MessageEvent<ConnectRequest | { type: string; }>, getHighlighter) => {
  const data = event.data;
  if (data.type !== "connect-review-diff" || !("port" in data)) return false;
  const { port } = data;
  const viewport = new ReviewDiffHighlighter();
  let source: DiffSource | undefined;

  async function highlight({ id, diff, options, window }: HighlightRequest): Promise<DiffWorkerResponse> {
    if (diff) {
      source = {
        cacheKey: window.key,
        fileDiff: diff,
      };
    }
    const current = source;
    if (!current || current.cacheKey !== window.key) {
      return {
        id,
        error: "Missing source for review diff",
      };
    }
    const highlighter = await getHighlighter();
    await loadFileLanguages(current.fileDiff, highlighter);
    if (source !== current) {
      return {
        id,
        error: "Review diff released",
      };
    }
    const result = viewport.highlight({
      diff: current.fileDiff,
      highlighter,
      options,
      window,
    });
    return {
      id,
      result: packDiffWindow(result),
    };
  }

  const reply = (message: DiffWorkerResponse): void => port.postMessage(message);
  port.addEventListener("message", (request: MessageEvent<DiffWorkerRequest>) => {
    const input = request.data;
    if (input.type === "release") {
      if (source?.cacheKey === input.key) source = void 0;
      viewport.release(input.key);
    } else {
      void highlight(input).then(reply, (error: unknown) => reply({
        id   : input.id,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  });
  port.start();
  return true;
});
