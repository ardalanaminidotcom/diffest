/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { DiffHighlightWindow, HighlightDiffWindowInput } from "@pierre/diffs/worker/windowed";
import {
  type FileDiffMetadata,
  type LineInfo,
  type ThemedDiffResult,
  DiffRowCursor,
  getFiletypeFromFileName,
  getHighlighterThemeStyles,
  renderTokenLines,
} from "@pierre/diffs";

import { type Tokens, FileCheckpoints, checkpointLines } from "./diff-highlight-checkpoints.js";

type Rows = Map<number, LineInfo>;
const backgroundSliceMs = 8;

function visibleRows(diff: FileDiffMetadata, window: DiffHighlightWindow): [Rows, Rows] {
  const deletions: Rows = new Map();
  const additions: Rows = new Map();
  const cursor = new DiffRowCursor({
    ...window,
    diff,
  });
  while (cursor.next()) {
    if (cursor.hasDeletion) {
      deletions.set(cursor.deletionLineIndex, {
        type         : cursor.type === "change" ? "change-deletion" : cursor.type,
        lineNumber   : cursor.deletionLineNumber,
        ...cursor.type !== "change" && { altLineNumber: cursor.additionLineNumber },
        lineIndex    : `${ cursor.deletionUnifiedLineIndex },${ cursor.splitLineIndex }`,
      });
    }
    if (cursor.hasAddition) {
      additions.set(cursor.additionLineIndex, {
        type         : cursor.type === "change" ? "change-addition" : cursor.type,
        lineNumber   : cursor.additionLineNumber,
        ...cursor.type !== "change" && { altLineNumber: cursor.deletionLineNumber },
        lineIndex    : `${ cursor.additionUnifiedLineIndex },${ cursor.splitLineIndex }`,
      });
    }
  }
  return [deletions, additions];
}

function firstBlock(rows: Rows): number {
  return Math.floor((rows.keys().next().value ?? Infinity) / checkpointLines);
}

function nextCheckpoint(side: FileCheckpoints): number {
  const block = side.states.length - 1;
  return block < side.lastBlock ? block : Infinity;
}

function advanceBoth(sides: [FileCheckpoints, FileCheckpoints], target: number): void {
  const [deletions, additions] = sides;
  for (let block = Math.min(nextCheckpoint(deletions), nextCheckpoint(additions)); block < target; block++) {
    const oldMissing = block < deletions.lastBlock && deletions.states.length === block + 1;
    const newMissing = block < additions.lastBlock && additions.states.length === block + 1;
    if (oldMissing && newMissing && deletions.canShare(additions, block)) {
      deletions.advance(block);
      additions.states[block + 1] = deletions.states[block + 1];
    } else {
      if (oldMissing) deletions.advance(block);
      if (newMissing) additions.advance(block);
    }
  }
}

function highlightRows(
  side: FileCheckpoints,
  rows: Rows,
  tokensFor: (block: number) => Tokens,
): ThemedDiffResult["code"]["additionLines"] {
  const highlighted: ThemedDiffResult["code"]["additionLines"] = [];
  const indexes = [...rows.keys()];
  const last = indexes.at(-1);
  if (last == null) return highlighted;
  for (let block = Math.min(firstBlock(rows), side.states.length - 1); block * checkpointLines <= last; block++) {
    const start = block * checkpointLines;
    const end = side.endOf(block);
    const visible = indexes.filter(index => index >= start && index < end);
    if (visible.length === 0) {
      if (side.states.length === block + 1) side.advance(block);
      continue;
    }
    const result = tokensFor(block);
    side.states[block + 1] = result.grammarState;
    const lines = renderTokenLines(visible.map(index => result.tokens[index - start] ?? []), {
      state: { lineInfo: visible.map(index => rows.get(index)) },
    });
    for (const [index, sourceLine] of visible.entries()) {
      const line = lines.at(index);
      if (line) highlighted[sourceLine] = line;
    }
  }
  return highlighted;
}

interface HighlightSession {
  sides: [FileCheckpoints, FileCheckpoints];
  dispose?(): void;
}

function prepareEnd(active: HighlightSession): void {
  if (active.dispose) return;
  const { sides } = active;
  const nextBlock = (): number => Math.min(...sides.map(nextCheckpoint));
  if (!Number.isFinite(nextBlock())) return;

  const channel = new MessageChannel();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let slice = 0;
  const post = (): void => channel.port2.postMessage(null);
  const dispose = (): void => {
    clearTimeout(timer);
    channel.port1.close();
    channel.port2.close();
    delete active.dispose;
  };
  active.dispose = dispose;
  channel.port1.addEventListener("message", () => {
    const deadline = performance.now() + backgroundSliceMs;
    let block = nextBlock();
    while (Number.isFinite(block) && performance.now() < deadline) {
      advanceBoth(sides, block + 1);
      block = nextBlock();
    }
    if (!Number.isFinite(block)) dispose();

    // A timer gives incoming viewport messages a turn ahead of another batch.
    else if (++slice % 3 === 0) timer = setTimeout(post, 0);
    else post();
  });
  channel.port1.start();
  post();
}

class ReviewDiffHighlighter {

  readonly #sessions = new Map<number, HighlightSession>();

  #preparing: HighlightSession | undefined;

  public release(key?: number): void {
    if (key == null) {
      this.#preparing?.dispose?.();
      this.#preparing = void 0;
      this.#sessions.clear();
      return;
    }
    const session = this.#sessions.get(key);
    if (session && this.#preparing === session) {
      session.dispose?.();
      this.#preparing = void 0;
    }
    this.#sessions.delete(key);
  }

  public highlight({ diff, highlighter, options, window }: HighlightDiffWindowInput): ThemedDiffResult {
    const { theme } = options;
    const themeStyles = getHighlighterThemeStyles({
      theme,
      highlighter,
    });
    let session = this.#sessions.get(window.key);
    if (!session) {
      const oldLanguage = diff.lang ?? getFiletypeFromFileName(diff.prevName ?? diff.name);
      const newLanguage = diff.lang ?? getFiletypeFromFileName(diff.name);
      session = {
        sides: [
          new FileCheckpoints({
            lines   : diff.deletionLines,
            language: oldLanguage,
          }, highlighter, options),
          new FileCheckpoints({
            lines   : diff.additionLines,
            language: newLanguage,
          }, highlighter, options),
        ],
      };
    }

    // Keep the neighboring file's checkpoints while it shares the viewport.
    this.#sessions.delete(window.key);
    this.#sessions.set(window.key, session);
    const retainedFiles = 2;
    const oldest = this.#sessions.keys().next().value;
    if (this.#sessions.size > retainedFiles && oldest != null) this.release(oldest);
    const { sides } = session;
    const [deletions, additions] = sides;
    const [oldRows, newRows] = visibleRows(diff, window);
    const start = Math.min(firstBlock(oldRows), firstBlock(newRows));
    if (Number.isFinite(start)) advanceBoth(sides, start);
    const shared = new Map<number, Tokens>();
    const deletionLines = highlightRows(deletions, oldRows, (block) => {
      const result = deletions.tokens(deletions.text(block), deletions.states[block]);
      shared.set(block, result);
      return result;
    });
    const additionLines = highlightRows(additions, newRows, (block) => {
      const result = shared.get(block);
      return result && deletions.canShare(additions, block)
        ? result
        : additions.tokens(additions.text(block), additions.states[block]);
    });
    if (this.#preparing !== session) {
      this.#preparing?.dispose?.();
      this.#preparing = session;
    }
    prepareEnd(session);
    return {
      code: {
        deletionLines,
        additionLines,
      },
      themeStyles,
      baseThemeType: typeof theme === "string" ? highlighter.getTheme(theme).type : void 0,
    };
  }

}

export { ReviewDiffHighlighter };
