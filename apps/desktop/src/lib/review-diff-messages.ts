/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type {
  DiffsHighlighter,
  ExpandedHunksMap,
  FileDiffMetadata,
  RenderDiffOptions,
  ThemedDiffResult,
} from "@pierre/diffs";

interface ConnectRequest {
  type: "connect-review-diff";
  port: MessagePort;
}

interface DiffHighlightRange {
  startingLine: number;
  totalLines: number;
  diffStyle: "split" | "unified";
  expandedHunks: ExpandedHunksMap | true;
  collapsedContextThreshold: number;
}

interface DiffHighlightWindow extends DiffHighlightRange {
  key: number;
}

interface HighlightDiffWindowInput {
  diff: FileDiffMetadata;
  highlighter: DiffsHighlighter;
  options: RenderDiffOptions;
  window: DiffHighlightWindow;
}

interface HighlightRequest {
  type: "highlight";
  id: number;
  diff?: FileDiffMetadata;
  options: RenderDiffOptions;
  window: DiffHighlightWindow;
}

interface ReleaseRequest {
  type: "release";
  key: number;
}

type DiffWorkerRequest = HighlightRequest | ReleaseRequest;
type Rows = ThemedDiffResult["code"]["additionLines"];
type IndexedRows = Array<[string, Rows[number]]>;

interface HighlightedWindow extends Omit<ThemedDiffResult, "code"> {
  code: {
    deletionLines: IndexedRows;
    additionLines: IndexedRows;
  };
}

interface HighlightedResponse {
  id: number;
  result: HighlightedWindow;
}

interface ErrorResponse {
  id: number;
  error: string;
}

type DiffWorkerResponse = HighlightedResponse | ErrorResponse;

function packDiffWindow({ code, ...styles }: ThemedDiffResult): HighlightedWindow {
  return {
    ...styles,
    code: {
      deletionLines: Object.entries(code.deletionLines),
      additionLines: Object.entries(code.additionLines),
    },
  };
}

function indexRows(entries: IndexedRows): Rows {
  const rows: Rows = [];
  for (const [index, line] of entries) rows[Number(index)] = line;
  return rows;
}

function unpackDiffWindow({ code, ...styles }: HighlightedWindow): ThemedDiffResult {
  return {
    ...styles,
    code: {
      deletionLines: indexRows(code.deletionLines),
      additionLines: indexRows(code.additionLines),
    },
  };
}

export { packDiffWindow, unpackDiffWindow };
export type {
  ConnectRequest,
  DiffHighlightRange,
  DiffHighlightWindow,
  DiffWorkerRequest,
  DiffWorkerResponse,
  HighlightDiffWindowInput,
  HighlightRequest,
};
