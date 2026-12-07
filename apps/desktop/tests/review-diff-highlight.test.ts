import type { ConnectRequest, DiffWorkerRequest, DiffWorkerResponse } from "../src/lib/review-diff-messages.js";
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
import { expect, it, vi } from "vitest";
import { ReviewDiffHighlighter } from "../src/lib/review-diff-highlight.js";

import { createReviewDiffPool } from "../src/lib/review-diff-pool.js";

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
  const requests: DiffWorkerRequest[] = [];
  const highlightedRows: number[] = [];
  let port: MessagePort | undefined;
  let terminated = false;
  const bridge = Object.assign(worker, {
    onmessage     : null,
    onmessageerror: null,
    onerror       : null,
    postMessage(data: ConnectRequest | { type: string; }) {
      if (terminated) return;
      const isConnection = data.type === "connect-review-diff" && "port" in data;
      if (isConnection) {
        port = data.port;
        port.addEventListener("message", (event: MessageEvent<DiffWorkerRequest>) => {
          requests.push(event.data);
        });
        const send = port.postMessage.bind(port);
        vi.spyOn(port, "postMessage").mockImplementation((message: DiffWorkerResponse) => {
          if ("result" in message) highlightedRows.push(message.result.code.additionLines.length);
          send(message);
        });
      }
      const message = isConnection ? data : structuredClone(data);
      queueMicrotask(() => scope.dispatchEvent(new MessageEvent("message", { data: message })));
    },
    terminate() {
      terminated = true;
      port?.close();
    },
  });
  vi.stubGlobal("self", scope);
  vi.stubGlobal("postMessage", (data: unknown) => {
    queueMicrotask(() => worker.dispatchEvent(new MessageEvent("message", { data: structuredClone(data) })));
  });
  await import("../src/lib/review-diff-worker.js");
  const pool = createReviewDiffPool(() => bridge);
  const onRender = vi.fn();
  const viewer = new DiffHunksRenderer({
    theme          : DEFAULT_THEMES,
    diffStyle      : "unified",
    expandUnchanged: true,
  }, getLineAnnotationName, onRender, pool);
  const name = "fixture.ts";
  const wait = { timeout: 5000 };
  const before = Array.from({ length: 4200 }, (_, index) => `const v${ index } = 1;\n`).join("");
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
    startingLine: 4160,
  };

  try {
    await pool.initialize();
    viewer.renderDiff(diff, firstView);
    await vi.waitFor(() => expect(onRender).toHaveBeenCalled(), wait);
    onRender.mockClear();
    const intermediate = {
      ...firstView,
      startingLine: 280,
    };
    const superseded = {
      ...firstView,
      startingLine: 420,
    };
    viewer.renderDiff(diff, intermediate);
    viewer.renderDiff(diff, superseded);
    viewer.renderDiff(diff, lastView);
    await vi.waitFor(() => expect(onRender).toHaveBeenCalled(), wait);
    expect(onRender).toHaveBeenCalledTimes(1);
    const result = viewer.renderDiff(diff, lastView);
    expect(result?.rowCount).toBe(lastView.totalLines);
    const requestedLines = requests.filter(request => request.type === "highlight")
      .map(request => request.window.startingLine);
    expect(requestedLines).toEqual([firstView.startingLine, intermediate.startingLine, lastView.startingLine]);
    expect(requests.filter(request => request.type === "highlight" && request.diff)).toHaveLength(1);
    expect(highlightedRows).toEqual([firstView.totalLines - 1, intermediate.totalLines, lastView.totalLines]);
    viewer.recycle();
    await vi.waitFor(() => expect(requests.some(request => request.type === "release")).toBe(true), wait);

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
    await vi.waitFor(() => expect(onRender).toHaveBeenCalled(), wait);
    expect(requests.filter(request => request.type === "highlight" && request.diff)).toHaveLength(2);
    expect(highlightedRows.at(-1)).toBe(lastView.totalLines);
  } finally {
    viewer.cleanUp();
    pool.dispose();
    vi.unstubAllGlobals();
    await disposeHighlighter();
  }
});
