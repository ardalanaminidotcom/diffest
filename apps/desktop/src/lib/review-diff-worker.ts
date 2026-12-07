import { registerWindowedDiffWorker } from "@pierre/diffs/worker/windowed";
import { ReviewDiffHighlighter } from "./review-diff-highlight.js";

registerWindowedDiffWorker(new ReviewDiffHighlighter());
