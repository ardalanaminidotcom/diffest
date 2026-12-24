/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
import type { GitHubReview } from "./github.js";
import type { ChangedFile } from "./revisions.js";
import { type CodeViewItem, type FileDiffMetadata, hydratePartialDiff, parsePatchFiles } from "@pierre/diffs";
import { type FileDetails, fileName } from "./file-details.js";
import { pagePlaceholder } from "./patch-pages.js";

interface PatchSummary {
  added: number;
  removed: number;
}

interface ReviewPatch extends PatchSummary {
  binary: boolean;
  document?: "markdown" | "svg" | undefined;
  omittedChanges?: boolean;
  item: Omit<Extract<CodeViewItem<undefined>, { type: "diff"; }>, "id">
    | Omit<Extract<CodeViewItem<undefined>, { type: "file"; }>, "id">;
  modes: string;
}

const rawHunkHeader = /(?<=^|\n)(@{2,}) (?:-\d+(?:,\d+)? )+\+\d+(?:,\d+)? \1(?: [^\r\n]*)?(?:\r?\n|$)/gu;

function parseFiles(patch: string): FileDiffMetadata[] {
  return parsePatchFiles(patch, { throwOnError: true }).flatMap(result => result.files);
}

function previewItem({ path, previousPath }: ChangedFile): ReviewPatch["item"] {
  return {
    type: "file",
    file: {
      name: fileName(path),
      ...previousPath && { prevName: previousPath },
      contents: "",
      lang    : "text",
    },
  };
}

function parseReviewPatch(file: ChangedFile, inferBinaryByExtension = true): ReviewPatch {
  const { patch, path, previousPath } = file;
  const name = fileName(path);
  const modes = patch.match(/^(?:old|new) mode [0-7]{6}$/gmu)?.join("\n") ?? "";
  const symlink = /^(?:(?:(?:old|new) mode|(?:new|deleted) file mode)|index [\da-f]+\.\.[\da-f]+) 120000$/mu.test(patch);
  let document: ReviewPatch["document"];
  if (!symlink && file.status !== "U") {
    if (/\.svg$/iu.test(path)) document = "svg";
    else if (/\.(?:md|markdown)$/iu.test(path)) document = "markdown";
  }
  if (file.pages) {
    return {
      document,
      added  : file.pages.added,
      removed: file.pages.removed,
      binary : false,
      modes,
      item   : {
        type    : "diff",
        fileDiff: pagePlaceholder(file.pages.rows[0] ?? 1, file),
      },
    };
  }
  const previewFile = /\.(?:gif|jpe?g|pdf|png|webp)$/iu;
  const previewByExtension = inferBinaryByExtension && !symlink
    && (previewFile.test(path) || previewFile.test(previousPath ?? ""));
  const binary = /^(?:Binary files .* differ|GIT binary patch)$/mu.test(patch) || previewByExtension;
  if (binary) {
    return {
      binary,
      added  : 0,
      removed: 0,
      item   : previewItem(file),
      modes,
    };
  }

  // Older snapshots can contain only hunks. The original path is applied to the parsed result.
  const input = patch.startsWith("@@ ") ? `--- a/file\n+++ b/file\n${ patch }` : patch;
  let files: FileDiffMetadata[] = [];
  try {
    if (input) files = parseFiles(input);
  } catch {
    // Git can omit standard path prefixes or the context marker on empty lines.
    const compatible = input.replaceAll(/^diff --git .+$/gmu, "diff --git a/file b/file")
      .replaceAll(/\n(?=\n)/gu, "\n ");
    if (compatible !== input) {
      try {
        files = parseFiles(compatible);
      } catch {
        // Keep the original Git output readable when Pierre cannot parse it.
      }
    }
  }

  let added = 0;
  let removed = 0;
  for (const diff of files) {
    for (const hunk of diff.hunks) {
      added += hunk.additionLines;
      removed += hunk.deletionLines;
    }
  }
  const diff = files.at(0);
  if (files.length === 1 && diff && diff.hunks.length > 0) {
    const fileDiff = {
      ...diff,
      name,
    };
    if (previousPath) fileDiff.prevName = previousPath;
    else delete fileDiff.prevName;
    return {
      binary,
      document,
      added,
      removed,
      item: {
        type: "diff",
        fileDiff,
      },
      modes,
    };
  }

  return {
    binary,
    document,
    added,
    removed,
    item: {
      type: "file",
      file: {
        name,
        contents: patch.replaceAll(rawHunkHeader, ""),
        lang    : "text",
      },
    },
    modes: "",
  };
}

function hydrateReviewDiff(diff: FileDiffMetadata, { before, after }: FileDetails): FileDiffMetadata | null {
  if (typeof before?.text !== "string" || typeof after?.text !== "string") return null;
  const hydrated = hydratePartialDiff("clone", diff, {
    oldFile: {
      name    : fileName(before.path),
      contents: before.text,
    },
    newFile: {
      name    : fileName(after.path),
      contents: after.text,
    },
  });

  // Worktree filters can make the bytes on disk differ from the Git patch.
  const matches = diff.hunks.every((hunk, index) => {
    const full = hydrated.hunks.at(index);
    if (!full) return false;
    return diff.additionLines.slice(hunk.additionLineIndex, hunk.additionLineIndex + hunk.additionCount)
      .every((line, offset) => line === hydrated.additionLines[full.additionLineIndex + offset])
      && diff.deletionLines.slice(hunk.deletionLineIndex, hunk.deletionLineIndex + hunk.deletionCount)
        .every((line, offset) => line === hydrated.deletionLines[full.deletionLineIndex + offset]);
  });
  return matches ? hydrated : null;
}

function parseGitHubReviewPatch(file: GitHubReview["files"][number]): ReviewPatch {
  const { patch } = file;

  // GitHub omits the last patch newline, including when the blob has one.
  const summary = parseReviewPatch({
    ...file,
    patch: patch && !patch.endsWith("\n") ? `${ patch }\n` : patch,
  }, false);
  return {
    ...summary,
    binary        : file.pages ? false : !patch || summary.binary,
    omittedChanges: file.unavailable === true || summary.added < file.additions || summary.removed < file.deletions,
  };
}

export { hydrateReviewDiff, parseGitHubReviewPatch, parseReviewPatch, previewItem };
export type { ReviewPatch };
