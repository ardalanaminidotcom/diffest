/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */

import type { GitHubRepository, GitHubRevision } from "./github.js";
import type { ImageViewerOptions } from "./image-viewer.js";
import type { ChangedFile, Comparison } from "./revisions.js";
import { invoke } from "@tauri-apps/api/core";

interface GitHubFileReview {
  accountId: number | null;
  repository: GitHubRepository;
  number: number;
  pageResource?: number | undefined;
  revision: GitHubRevision;
  mergeBase: string | null;
  headRepository: GitHubRepository | null;
}

interface GitHubFileSource extends GitHubFileReview, Pick<ChangedFile, "path" | "previousPath" | "status"> {
  kind: "github";
}

interface FileReview {
  comparison: Comparison | null;
  fingerprint?: string | undefined;
  github?: GitHubFileReview | undefined;
}

type FileDetailsSource
  = | {
    kind: "comparison";
    start: string;
    end: string;
    path: string;
    previousPath: string | null;
    pathBytes?: number[] | undefined;
    previousPathBytes?: number[] | undefined;
    status: string;
  }
  | {
    kind: "worktree";
    fingerprint: string;
    path: string;
    previousPath: string | null;
    pathBytes?: number[] | null | undefined;
    previousPathBytes?: number[] | null | undefined;
  }
  | GitHubFileSource;

interface FileVersion {
  path: string;
  byteSize: number | null;
  format: string | null;
  preview: string | null;
  text?: string;
}

interface FileDetails {
  before: FileVersion | null;
  after: FileVersion | null;
}

type FilePreview = FileDetails | Promise<FileDetails | null>;

const bytesPerKilobyte = 1000;
const bytesPerMegabyte = bytesPerKilobyte * bytesPerKilobyte;
const sizeFormatter = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
const imageFormats = new Set(["JPEG", "PNG", "GIF", "WebP"]);

function formatByteSize(bytes: number, exact = false): string {
  if (exact) return `${ sizeFormatter.format(bytes) } bytes`;
  if (bytes >= bytesPerMegabyte) return `${ sizeFormatter.format(bytes / bytesPerMegabyte) } MB`;
  if (bytes >= bytesPerKilobyte) return `${ sizeFormatter.format(bytes / bytesPerKilobyte) } KB`;
  return `${ bytes } B`;
}

function formatSizeChange(delta: number, exact = false): string {
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "";
  return sign + formatByteSize(Math.abs(delta), exact);
}

function fileSizeChange(details: FileDetails): number | null {
  if (!(details.before || details.after)) return null;
  const before = details.before === null ? 0 : details.before.byteSize;
  const after = details.after === null ? 0 : details.after.byteSize;
  return before != null && after != null ? after - before : null;
}

function fileDetailsSource(
  file: ChangedFile,
  { comparison, fingerprint, github }: FileReview,
): FileDetailsSource | null {
  if (github) {
    return {
      kind        : "github",
      ...github,
      path        : file.path,
      previousPath: file.previousPath,
      status      : file.status,
    };
  }
  const paths = {
    path             : file.path,
    previousPath     : file.previousPath,
    pathBytes        : file.pathBytes,
    previousPathBytes: file.previousPathBytes,
  };
  if (typeof fingerprint === "string") {
    return {
      kind             : "worktree",
      fingerprint,
      ...paths,
      pathBytes        : paths.pathBytes ?? null,
      previousPathBytes: paths.previousPathBytes ?? null,
    };
  }
  return comparison && {
    kind  : "comparison",
    start : comparison.start,
    end   : comparison.end,
    status: file.status,
    ...paths,
  };
}

async function readReviewFile(checkout: string, source: FileDetailsSource, text = false): Promise<FileDetails | null> {
  if (source.kind === "github") {
    return invoke("github_read_file", {
      checkout,
      source,
      text,
    });
  }
  const command = text ? "read_diff_context" : "read_file_details";
  return invoke(command, {
    checkout,
    source,
  });
}

async function openReviewImage(
  checkout: string,
  source: FileDetailsSource,
  options: ImageViewerOptions,
): Promise<void> {
  const command = source.kind === "github" ? "github_open_image_viewer" : "open_image_viewer";
  return invoke(command, {
    checkout,
    source,
    options,
  });
}

function isImageVersion(version: FileVersion | null): boolean {
  return version?.preview != null || imageFormats.has(version?.format ?? "");
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export {
  fileDetailsSource, fileName, fileSizeChange, formatByteSize, formatSizeChange, isImageVersion,
  openReviewImage, readReviewFile,
};
export type { FileDetails, FileDetailsSource, FilePreview, FileVersion, GitHubFileReview };
