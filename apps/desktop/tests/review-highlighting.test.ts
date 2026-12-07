/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { WorkerRequest } from "@pierre/diffs/worker";
import { Worker as ThreadWorker } from "node:worker_threads";
import {
  type FileDiffMetadata,
  type ThemedDiffResult,
  disposeHighlighter,
  getHighlighterIfLoaded,
  parseDiffFromFile,
} from "@pierre/diffs";
import { expect, it } from "vitest";
import { ReviewWorkerPool } from "../src/lib/review-worker-pool.js";

async function requestColors(pool: ReviewWorkerPool, diff: FileDiffMetadata): Promise<ThemedDiffResult> {
  return new Promise((resolve, reject) => {
    pool.highlightDiffAST({
      __id: diff.name,
      onHighlightSuccess(renderedDiff, result) {
        resolve(result);
      },
      onHighlightError(error) {
        reject(error);
      },
      onLocalFallback() {
        reject(new Error("The worker failed to highlight the fixture"));
      },
    }, diff);
  });
}

function launchWorker(engine: (name: string) => void): Worker {
  const thread = new ThreadWorker(`
    const { parentPort, workerData } = require("node:worker_threads");
    globalThis.self = globalThis;
    globalThis.addEventListener = (name, listener) => {
      if (name === "message") parentPort.on(name, data => listener({ data }));
    };
    globalThis.postMessage = (data, transfer) => parentPort.postMessage(data, transfer);
    import(workerData).catch(error => { throw error; });
  `, {
    eval      : true,
    workerData: import.meta.resolve("@pierre/diffs/worker/worker-portable.js"),
    execArgv   : [],
  });
  const worker = new EventTarget();
  thread.on("message", (data: unknown) => worker.dispatchEvent(new MessageEvent("message", { data })));
  thread.on("error", error => worker.dispatchEvent(new ErrorEvent("error", {
    error,
    message: error instanceof Error ? error.message : String(error),
  })));
  return Object.assign(worker, {
    onmessage     : null,
    onmessageerror: null,
    onerror       : null,
    postMessage(request: WorkerRequest) {
      if (request.type === "initialize") engine(request.preferredHighlighter);
      thread.postMessage(request, []);
    },
    terminate() {
      void thread.terminate();
    },
  });
}

it("uses whole-file context in a shared fast worker and retains Shiki language coverage", async () => {
  const engines: string[] = [];
  const pool = new ReviewWorkerPool(() => launchWorker(engine => engines.push(engine)));
  try {
    const name = "deep.ts";
    const commentBody = Array.from({ length: 4200 }, () => "const unchanged = 1;");
    const before = ["// A comment", "/*", ...commentBody, "*/", ""].join("\n");
    const after = before.replace("const unchanged = 1;\n*/", "const changed = 2;\n*/");
    const diff = parseDiffFromFile({
      name,
      contents: before,
    }, {
      name,
      contents: after,
    });
    const result = await requestColors(pool, diff);
    const changed = result.code.additionLines[commentBody.length + 1];
    expect(JSON.stringify(changed)).toContain("--diffs-token-dark");
    expect(changed).toMatchObject({
      type    : "element",
      children: [{ children: [{ value: "const changed = 2;" }] }],
    });
    expect(getHighlighterIfLoaded()?.name).toBe("shiki-js");
    expect(engines).toEqual(["highlights"]);

    const logo = parseDiffFromFile(null, {
      name    : "pattern.logo",
      contents: "repeat 4 [ fd 100 rt 90 ]\n",
    });
    const fallback = await requestColors(pool, logo);
    expect(JSON.stringify(fallback.code.additionLines[0])).toContain("--diffs-token-dark");
    expect(engines).toEqual(["highlights", "shiki-js"]);
  } finally {
    pool.terminate();
    await disposeHighlighter();
  }
});
