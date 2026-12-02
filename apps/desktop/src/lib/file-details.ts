/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */

import type { ChangedFile, Comparison } from "./revisions.js";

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
  };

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
  comparison: Comparison | null,
  fingerprint: string | null,
): FileDetailsSource | null {
  const paths = {
    path             : file.path,
    previousPath     : file.previousPath,
    pathBytes        : file.pathBytes,
    previousPathBytes: file.previousPathBytes,
  };
  if (fingerprint !== null) {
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

function isImageVersion(version: FileVersion | null): boolean {
  return version?.preview != null || imageFormats.has(version?.format ?? "");
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export { fileDetailsSource, fileName, fileSizeChange, formatByteSize, formatSizeChange, isImageVersion };
export type { FileDetails, FileVersion };
