/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { DiffHighlightWindow } from "@pierre/diffs/worker/windowed";
import {
  DEFAULT_THEMES,
  DiffHunksRenderer,
  DiffRowCursor,
  disposeHighlighter,
  getLineAnnotationName,
  getSharedHighlighter,
  parseDiffFromFile,
  renderDiffWithHighlighter,
} from "@pierre/diffs";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import { expect, it, vi } from "vitest";
import { ReviewDiffHighlighter } from "../src/lib/review-diff-highlight.js";

interface WorkerRequest {
  type: string;
  window?: DiffHighlightWindow;
  diff?: unknown;
}

it("keeps both versions correctly highlighted when jumping across a multiline edit", async () => {
  const name = "fixture.ts";
  const innerLines = 360;
  const earlierLine = 315;
  const nearEnd = 332;
  const body = Array.from({ length: innerLines }, () => "const value = 'text';");
  const before = ["/*", ...body, "*/", ""].join("\n");
  const after = before.replace("/*", "//").replace("*/", "const end = 1;");
  const diff = parseDiffFromFile({
    name,
    contents: before,
  }, {
    name,
    contents: after,
  });
  const highlighter = await getSharedHighlighter({
    themes: Object.values(DEFAULT_THEMES),
    langs : ["typescript"],
  });
  const viewport = new ReviewDiffHighlighter();
  const options = {
    theme                : DEFAULT_THEMES,
    useTokenTransformer  : false,
    tokenizeMaxLineLength: 1000,
    lineDiffType         : "word-alt" as const,
    maxLineDiffLength    : 1000,
  };

  try {
    const full = renderDiffWithHighlighter(diff, highlighter, options);
    for (const [id, startingLine] of [0, nearEnd, earlierLine].entries()) {
      const window = {
        id,
        key                      : 1,
        startingLine,
        totalLines               : 20,
        diffStyle                : "unified" as const,
        expandedHunks            : true as const,
        collapsedContextThreshold: 1,
      };
      const result = viewport.highlight({
        diff,
        highlighter,
        options,
        window,
      });
      const rows = new DiffRowCursor({
        ...window,
        diff,
      });
      let visible = 0;
      while (rows.next()) {
        if (rows.hasDeletion) {
          const line = rows.deletionLineIndex;
          expect(result.code.deletionLines[line]).toEqual(full.code.deletionLines[line]);
          visible++;
        }
        if (rows.hasAddition) {
          const line = rows.additionLineIndex;
          expect(result.code.additionLines[line]).toEqual(full.code.additionLines[line]);
          visible++;
        }
      }
      const highlighted = Object.keys(result.code.deletionLines).length + Object.keys(result.code.additionLines).length;
      expect(highlighted).toBe(visible);
      expect(visible).toBeGreaterThan(0);
    }
  } finally {
    viewport.release();
    await disposeHighlighter();
  }
});

it("requests fresh worker colors when a virtualized viewer jumps to the end", async () => {
  const scope = new EventTarget();
  const worker = new EventTarget();
  const requests: WorkerRequest[] = [];
  const highlightedRows: number[] = [];
  let terminated = false;
  const bridge = Object.assign(worker, {
    onmessage     : null,
    onmessageerror: null,
    onerror       : null,
    postMessage(data: WorkerRequest) {
      if (terminated) return;
      requests.push(data);
      queueMicrotask(() => scope.dispatchEvent(new MessageEvent("message", { data: structuredClone(data) })));
    },
    terminate() {
      terminated = true;
    },
  });
  vi.stubGlobal("self", scope);
  vi.stubGlobal("postMessage", (data: { result?: { code?: { additionLines?: { indices?: number[]; }; }; }; }) => {
    const indices = data.result?.code?.additionLines?.indices;
    if (indices) highlightedRows.push(indices.length);
    queueMicrotask(() => worker.dispatchEvent(new MessageEvent("message", { data: structuredClone(data) })));
  });
  await import("../src/lib/review-diff-worker.js");
  const pool = new WorkerPoolManager({
    poolSize            : 1,
    windowedDiffMinLines: 300,
    workerFactory       : () => bridge,
  }, { theme: DEFAULT_THEMES });
  const onRender = vi.fn();
  const viewer = new DiffHunksRenderer({
    theme          : DEFAULT_THEMES,
    diffStyle      : "unified",
    expandUnchanged: true,
  }, getLineAnnotationName, onRender, pool);
  const name = "fixture.ts";
  const before = Array.from({ length: 400 }, (_, index) => `const v${ index } = 1;\n`).join("");
  const after = before.replace("v150 = 1", "v150 = 2");
  const diff = parseDiffFromFile({
    name,
    contents: before,
  }, {
    name,
    contents: after,
  });
  const firstView = {
    startingLine: 140,
    totalLines  : 20,
    bufferBefore: 0,
    bufferAfter : 0,
  };
  const lastView = {
    ...firstView,
    startingLine: 380,
  };

  try {
    await pool.initialize();
    viewer.renderDiff(diff, firstView);
    await vi.waitFor(() => expect(onRender).toHaveBeenCalled());
    onRender.mockClear();
    viewer.renderDiff(diff, lastView);
    await vi.waitFor(() => expect(onRender).toHaveBeenCalled());
    const result = viewer.renderDiff(diff, lastView);
    expect(result?.rowCount).toBe(lastView.totalLines);
    const requestedLines = requests.flatMap(request => request.window?.startingLine ?? []);
    expect(requestedLines).toEqual([firstView.startingLine, lastView.startingLine]);
    expect(requests.filter(request => request.window && request.diff)).toHaveLength(1);
    expect(highlightedRows).toEqual([firstView.totalLines - 1, lastView.totalLines]);
    viewer.recycle();
    expect(requests.some(request => request.type === "release-diff-window")).toBe(true);

    // Added files already have all their lines in the Git patch and do not hydrate.
    const addedFile = {
      name,
      contents: after,
    };
    const added = {
      ...parseDiffFromFile(null, addedFile),
      isPartial: true,
    };
    onRender.mockClear();
    viewer.renderDiff(added, lastView);
    await vi.waitFor(() => expect(onRender).toHaveBeenCalled());
    expect(requests.filter(request => request.window && request.diff)).toHaveLength(2);
    expect(highlightedRows.at(-1)).toBe(lastView.totalLines);
  } finally {
    viewer.cleanUp();
    pool.terminate();
    vi.unstubAllGlobals();
    await disposeHighlighter();
  }
});
